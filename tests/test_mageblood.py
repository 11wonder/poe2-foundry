import unittest
import build_diagnosis as bd


class MagebloodTests(unittest.TestCase):
    def test_legacy_rolls(self):
        trans = bd._get_en_zh_translator()
        labels = "紫晶 玄武岩 灰岩 钻石 黄金 坚岩 青玉 水银 红玉 蓝玉 白银 黑锑 硫磺 黄玉".split()
        names = "Amethyst Basalt Bismuth Diamond Gold Granite Jade Quicksilver Ruby Sapphire Silver Stibnite Sulphur Topaz".split()
        for label, name in zip(labels, names):
            en, zh = "Legacy of " + name, label + "遗产"
            self.assertEqual(bd._translate_mod_en_to_zh(en, trans), zh)
            self.assertEqual(bd._translate_mod_en_to_zh(label + " 继承", trans), zh)
            self.assertEqual(bd._translate_mod_zh_to_en(zh, trans), en)
        self.assertEqual(bd._translate_mod_en_to_zh("Legacy of Unknown", trans), "Legacy of Unknown")
