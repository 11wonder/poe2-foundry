"""Constrained planner contract; never call a provider."""
import unittest
import json
from copy import deepcopy
from unittest.mock import Mock, patch
import build_agent as agent


class BuildPlannerTests(unittest.TestCase):
    def setUp(self):
        self.plan={'name':'冰霜新星 · 离线验证','classKey':'Sorceress','ascendancy':'Sorceress1','level':90,
                   'skills':[{'active':'Ice Nova','supports':['Controlled Destruction']}],
                   'gear':[{'slot':'Weapon 1','item':'Withered Wand'}]}

    def test_bilingual_real_catalog(self):
        for kind,term in [('skill','冰霜新星'),('item','凋零法杖'),('mod','魔力上限'),('node','多管齐下')]:
            self.assertGreater(agent.query({'kind':kind,'text':term})['count'],0)
        self.assertEqual(agent.proposal(self.plan,False),self.plan)

    def test_invalid_operations_fail_closed(self):
        for patch in ({'buildXml':'raw'}, {'DPS':123}, {'name':'<input>'}, {'level':False},
                      {'ascendancy':'Witch1'}, {'gear':[{'slot':'Head','item':'unknown'}]},
                      {'skills':[{'active':'Controlled Destruction'}]}, {'targets':['999999999']},
                      {'alternatives':[{'level':34}]}, {'minimum':{'CombinedDPS':float('nan')}}):
            with self.subTest(patch=patch),self.assertRaises(ValueError):
                agent.proposal({**self.plan,**patch},False)

    def test_mod_level_and_family(self):
        fixture=deepcopy(self.plan)
        row=next(x for x in agent.query({'kind':'mod','category':'法杖','text':'魔力上限'})['rows'] if x[-1]>1)
        item=fixture['gear'][0];item.update(itemLevel=1,mods=[row[0]])
        with self.assertRaises(ValueError):agent.proposal(fixture,False)
        item.update(itemLevel=100,mods=[row[0],row[0]])
        with self.assertRaises(ValueError):agent.proposal(fixture,False)

    def test_edit_requires_permission_and_cannot_reset_class(self):
        api=Mock()
        with self.assertRaises(ValueError):agent.generate([],None,True,api,lambda:False,lambda _:None)
        api.assert_not_called()
        with self.assertRaises(ValueError):agent.proposal(self.plan,True)
        edit={'name':'副本','gear':self.plan['gear']}
        self.assertEqual(agent.proposal(edit,True),edit)

    def test_cancel_and_retry_bounded(self):
        history=[{'role':'user','content':'test'}]
        api=Mock(return_value={'choices':[{'message':{'role':'assistant','content':'not a plan'}}]})
        self.assertEqual(agent.generate(history,None,False,api,lambda:True,lambda _:None),{'cancelled':True})
        api.assert_not_called()
        with self.assertRaises(ValueError):agent.generate(history,None,False,api,lambda:False,lambda _:None)
        self.assertEqual(api.call_count,6)

    def test_bad_plan_can_be_corrected(self):
        trace=[]
        def fake(messages,tools):
            trace.append(messages[-1]['content'])
            args=self.plan if len(trace)>1 else {'name':'foo','rawXml':'invalid'}
            return {'choices':[{'message':{'role':'assistant','tool_calls':[{'id':'mock','type':'function','function':{'name':'submit_build','arguments':json.dumps(args)}}]}}]}
        result=agent.generate([{'role':'user','content':'test'}],None,False,fake,lambda:False,lambda _:None)
        self.assertEqual(result['build_plan'],self.plan)
        self.assertIn('error',trace[1])

    def test_feedback_cannot_relax_thresholds_or_append_groups(self):
        base={'summary':{'source':'pob2','stats':{'CombinedDPS':300}}}
        patch={'name':'副本','skills':[{'active':'Ice Nova','level':20,'replaceGroup':1}]}
        bad=[{**patch,'minimum':{'CombinedDPS':0}},{**patch,'skills':[{'active':'Ice Nova'}]},patch]
        history=[]
        def fake(messages,tools):
            history.append(messages[-1]['content'])
            return {'choices':[{'message':{'role':'assistant','tool_calls':[{'id':'f','type':'function','function':{'name':'submit_build','arguments':json.dumps(bad[len(history)-1])}}]}}]}
        result=agent.generate([{'role':'user','content':'保持约束'}],base,True,fake,lambda:False,lambda _:None,refine=True)
        self.assertEqual(result['build_plan'],patch)
        self.assertIn('"CombinedDPS": 300',history[0])
        self.assertIn('error',history[1])
        self.assertIn('error',history[2])

    def test_chat_budget_counts_tools_and_preserves_complete_batches(self):
        budget=4100
        wire=[]
        def fake(messages,tools):
            wire.append(agent._wire_size(messages)+agent._wire_size(tools))
            self.assertIn('keep latest request',[r.get('content') for r in messages])
            pending=[]
            for row in messages:
                if row.get('role')=='assistant':
                    self.assertFalse(pending)
                    pending=[tc['id'] for tc in row['tool_calls']]
                elif row.get('role')=='tool':
                    self.assertEqual(pending.pop(0),row['tool_call_id'])
                    json.loads(row['content'])
            self.assertFalse(pending)
            if len(wire)==6:
                return {'choices':[{'message':{'content':json.dumps(self.plan)}}]}
            calls=[{'id':f't{i}','function':{'name':'build_lookup','arguments':'{"kind":"mod","text":"抗性"}'}} for i in range(12)]
            return {'choices':[{'message':{'content':'x'*50000,'tool_calls':calls}}]}
        with patch.object(agent,'query',return_value={'count':16,'rows':[['冷却'*130] for _ in range(16)]}):
            output=agent.generate([{'role':'user','content':'old'*2000},{'role':'user','content':'keep latest request'}],None,False,fake,lambda:False,lambda _:None,budget=budget)
        self.assertEqual(output['build_plan'],self.plan)
        self.assertEqual(len(wire),6)
        self.assertLessEqual(max(wire),budget)

    def test_malformed_reply_has_actionable_error_and_small_budget_never_calls(self):
        messages=[{'role':'user','content':'合成测试'}]
        api=Mock(return_value={'choices':[]})
        with self.assertRaisesRegex(ValueError,'无法读取'):
            agent.generate(messages,None,False,api,lambda:False,lambda _:None)
        api.reset_mock()
        with self.assertRaisesRegex(ValueError,'上下文预算'):
            agent.generate(messages,None,False,api,lambda:False,lambda _:None,budget=200)
        api.assert_not_called()

    def test_oversized_edit_call_preserves_pairs_and_recovers(self):
        lookups=[{'id':str(i),'function':{'name':'build_lookup','arguments':{'kind':'item','text':str(i)}}} for i in range(19)]
        submit={'id':'plan','function':{'name':'submit_build','arguments':{'name':'狱火师副本','gear':self.plan['gear']}}}
        replies=[]
        def api(messages,tools):
            replies.append(messages)
            calls=lookups if len(replies)==1 else [*lookups,submit]
            return {'choices':[{'message':{'tool_calls':calls}}]}
        with patch.object(agent,'query',return_value={'count':0,'rows':[]}) as query:
            result=agent.generate([{'role':'user','content':'帮我看看这套狱火师自走旋风BD还能怎么优化'}],
                {'summary':{'source':'pob2'}},True,api,lambda:False,lambda _:None)
        self.assertEqual(query.call_count,12)
        self.assertEqual(result['build_plan']['name'],'狱火师副本')
        batch=next(m['tool_calls'] for m in replies[1] if m['role']=='assistant')
        outputs=[m for m in replies[1] if m['role']=='tool']
        self.assertEqual([c['id'] for c in batch],[m['tool_call_id'] for m in outputs])
        self.assertIn('分批',replies[1][0]['content'])
        self.assertIn('19',json.loads(outputs[0]['content'])['notice'])

    def test_invalid_tool_list_retries_without_executing(self):
        api=Mock(side_effect=[{'choices':[{'message':{'tool_calls':'bad'}}]},
                              {'choices':[{'message':{'content':json.dumps(self.plan)}}]}])
        result=agent.generate([{'role':'user','content':'生成'}],None,False,api,lambda:False,lambda _:None)
        self.assertEqual(result['build_plan'],self.plan)
        self.assertEqual(api.call_count,2)
