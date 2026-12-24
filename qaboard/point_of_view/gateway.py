"""
An OpenAI-compatible chat completions endpoint: a gateway (LiteLLM, OpenRouter...), or a provider's own.
The key goes to the base URL and nowhere else: redirects aren't followed.
"""
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

import requests


class GatewayError(Exception):
  """No answer from the model. Its text is for logs and admins: no key, no prompt in it"""


@dataclass
class Reply:
  text: str
  tool_calls: List[Dict[str, Any]] = field(default_factory=list)
  input_tokens: int = 0
  output_tokens: int = 0
  seconds: float = 0.0
  message: Dict[str, Any] = field(default_factory=dict)


@dataclass
class Gateway:
  base_url: str      # e.g. https://gateway.example.com/v1
  key: Optional[str] = None
  timeout: float = 30.0

  def chat(self, model: str, messages: List[Dict[str, Any]], max_tokens: int, tools: Optional[List[Dict[str, Any]]] = None,
           tool_choice: Any = None, timeout: Optional[float] = None) -> Reply:
    body: Dict[str, Any] = {'model': model, 'messages': messages, 'max_tokens': max_tokens}
    if tools:
      body.update(tools=tools, tool_choice=tool_choice or 'auto')
    started = time.monotonic()
    response = self._post(body, timeout)
    if response.status_code == 400 and 'max_completion_tokens' in response.text:
      # what OpenAI's reasoning models call it
      body['max_completion_tokens'] = body.pop('max_tokens')
      response = self._post(body, timeout)
    if response.status_code != 200:
      raise GatewayError(f"the gateway answered {response.status_code}: {self._clean(response.text)}")
    try:
      data = response.json()
      message = data['choices'][0]['message']
      usage = data.get('usage') or {}
      return Reply(text=message.get('content') or '', tool_calls=message.get('tool_calls') or [], message=message,
                   input_tokens=int(usage.get('prompt_tokens') or 0), output_tokens=int(usage.get('completion_tokens') or 0),
                   seconds=time.monotonic() - started)
    except (ValueError, KeyError, IndexError, TypeError, AttributeError) as e:
      raise GatewayError(f"the gateway's answer isn't a chat completion ({type(e).__name__})") from e

  def _post(self, body: Dict[str, Any], timeout: Optional[float]) -> requests.Response:
    headers = {'Authorization': f'Bearer {self.key}'} if self.key else {}
    try:
      return requests.post(f"{self.base_url.rstrip('/')}/chat/completions", json=body, headers=headers, timeout=(10, timeout or self.timeout), allow_redirects=False)
    except requests.RequestException as e:
      raise GatewayError(f"the gateway didn't answer: {type(e).__name__}") from e

  def _clean(self, text: str) -> str:
    text = ' '.join(text.split())[:200]
    return text.replace(self.key, '…') if self.key else text
