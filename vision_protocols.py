"""Pure request/response adapters for one-pass vision parsing.

No network calls live here. The transport layer can send the returned payload.
All adapters preserve the same canonical image block: data:image/*;base64,...
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class VisionRequest:
    prompt: str
    image_urls: tuple[str, ...]
    model: str
    max_tokens: int | None = None
    temperature: float | None = None

    def __post_init__(self):
        if not self.prompt.strip():
            raise ValueError("vision prompt cannot be empty")
        if not self.image_urls or len(self.image_urls) > 3:
            raise ValueError("vision requests require 1-3 images")
        if any(not x.startswith("data:image/") or "," not in x for x in self.image_urls):
            raise ValueError("vision images must be data URLs")
        if not self.model.strip():
            raise ValueError("vision model cannot be empty")


def _openai_content(request: VisionRequest) -> list[dict[str, Any]]:
    return [
        {"type": "text", "text": request.prompt},
        *({"type": "image_url", "image_url": {"url": url, "detail": "auto"}} for url in request.image_urls),
    ]


def _anthropic_content(request: VisionRequest) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = [{"type": "text", "text": request.prompt}]
    for url in request.image_urls:
        header, encoded = url.split(",", 1)
        media_type = header.removeprefix("data:").removesuffix(";base64")
        result.append({"type": "image", "source": {"type": "base64", "media_type": media_type, "data": encoded}})
    return result


def build_openai_chat(request: VisionRequest) -> dict[str, Any]:
    payload: dict[str, Any] = {"model": request.model, "messages": [{"role": "user", "content": _openai_content(request)}]}
    if request.max_tokens:
        payload["max_tokens"] = request.max_tokens
    if request.temperature is not None:
        payload["temperature"] = request.temperature
    return payload


def build_openai_responses(request: VisionRequest) -> dict[str, Any]:
    payload: dict[str, Any] = {"model": request.model, "input": [{"role": "user", "content": [{"type": "input_text", "text": request.prompt}, *({"type": "input_image", "image_url": url, "detail": "auto"} for url in request.image_urls)]}], "store": False}
    if request.max_tokens:
        payload["max_output_tokens"] = request.max_tokens
    if request.temperature is not None:
        payload["temperature"] = request.temperature
    return payload


def build_anthropic_messages(request: VisionRequest, system: str | None = None) -> tuple[dict[str, Any], dict[str, str]]:
    payload: dict[str, Any] = {"model": request.model, "max_tokens": request.max_tokens or 2048, "messages": [{"role": "user", "content": _anthropic_content(request)}]}
    if system:
        payload["system"] = system
    if request.temperature is not None:
        payload["temperature"] = request.temperature
    return payload, {"anthropic-version": "2023-06-01", "content-type": "application/json"}


def extract_text(protocol: str, response: dict[str, Any]) -> str:
    """Normalize common successful response shapes into one reviewable string."""
    if protocol == "openai-chat":
        value = response.get("choices", [{}])[0].get("message", {}).get("content", "")
        return value if isinstance(value, str) else "".join(p.get("text", "") for p in value if isinstance(p, dict))
    if protocol == "openai-responses":
        if isinstance(response.get("output_text"), str):
            return response["output_text"]
        return "\n".join(p.get("text", "") for item in response.get("output", []) for p in item.get("content", []) if isinstance(p, dict))
    if protocol == "anthropic-messages":
        return "\n".join(p.get("text", "") for p in response.get("content", []) if p.get("type") == "text")
    raise ValueError(f"unknown vision protocol: {protocol}")


__all__ = ["VisionRequest", "build_openai_chat", "build_openai_responses", "build_anthropic_messages", "extract_text"]
