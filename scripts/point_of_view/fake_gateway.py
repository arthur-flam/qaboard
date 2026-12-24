#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""
A chat completions endpoint without a model, to develop and test the commit page's point of view. It answers by script:
- the sentence: a dull but correct one, from the facts it is sent;
- the deeper analysis: it opens the first run's files, then its first image or changed file, then reports.
What it says means nothing about the quality of a model.

  uv run scripts/point_of_view/fake_gateway.py --port 5990 [--delay 1.5] [--wrong]     # --wrong: a number that isn't in the facts
  QABOARD_LLM_GATEWAY_URL=http://127.0.0.1:5990/v1 QABOARD_LLM_MODEL=fake-small QABOARD_LLM_CLOSER_MODEL=fake-large uv run scripts/dev.py up
"""
import argparse
import json
import re
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict


def glance(facts: str, wrong: bool = False) -> str:
  crashed = re.search(r'Crashed: \d+', facts)
  if wrong:
    return json.dumps({'tone': 'look', 'text': "PSNR dropped by 73.21 dB.", 'start': []})
  first = re.search(r'- (r1) ".*?": (.*)', facts)
  if not first:
    return json.dumps({'tone': 'fine', 'text': "Nothing worth your time here.", 'start': []})
  text = ("Some runs crash. " if crashed else '') + "The one to open first is r1 (a fake model wrote this)."
  return json.dumps({'tone': 'mixed', 'text': text, 'start': ['r1']})


def call(name: str, **args: Any) -> Dict[str, Any]:
  return {'role': 'assistant', 'content': None, 'tool_calls': [{'id': f'call_{name}', 'type': 'function', 'function': {'name': name, 'arguments': json.dumps(args)}}]}


def closer(messages: list) -> Dict[str, Any]:
  answers = [m['content'] for m in messages if m['role'] == 'tool']
  if not answers:
    return call('look_at_output', run='r1')
  if len(answers) == 1:
    files = re.findall(r'^- `([^`]+)` \((.*)\)', answers[0], re.MULTILINE)
    changed = [name for name, about in files if 'changed' in about] or [name for name, _ in files] or ['log.txt']
    image = next((name for name in changed if name.endswith(('.png', '.jpg'))), changed[0])
    return call('look_at_output', run='r1', path=image)
  images = sum(part['type'] == 'image_url' for m in messages if isinstance(m['content'], list) for part in m['content'])
  return call('report', summary="A fake model wrote this, to show where a deeper analysis goes.", findings=[
    {'text': f"It opened this run's files{' and was sent its images, next to the reference' if images else ''}.", 'run': 'r1', 'seen': True},
    {'text': "This finding has a number nobody measured, 98.7654, so it's left out.", 'run': 'r1'},
  ])


def answer(body: Dict[str, Any], wrong: bool = False) -> Dict[str, Any]:
  messages = body['messages']
  if body.get('tools'):
    message = closer(messages)
  else:
    message = {'role': 'assistant', 'content': glance(messages[-1]['content'], wrong)}
  size = len(json.dumps([m for m in messages if not isinstance(m['content'], list)]))
  return {'choices': [{'index': 0, 'message': message, 'finish_reason': 'stop'}], 'usage': {'prompt_tokens': size // 4, 'completion_tokens': len(json.dumps(message)) // 4}}


def make_server(port: int = 0, delay: float = 0, wrong: bool = False) -> ThreadingHTTPServer:
  class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
      body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
      self.server.requests.append({'path': self.path, 'authorization': self.headers.get('Authorization'), 'body': body})
      time.sleep(delay)
      content = json.dumps(answer(body, wrong)).encode()
      self.send_response(200)
      self.send_header('Content-Type', 'application/json')
      self.send_header('Content-Length', str(len(content)))
      self.end_headers()
      self.wfile.write(content)

    def log_message(self, *args):
      pass
  server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
  server.requests = []
  return server


if __name__ == '__main__':
  parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
  parser.add_argument('--port', type=int, default=5990)
  parser.add_argument('--delay', type=float, default=1.5)
  parser.add_argument('--wrong', action='store_true')
  args = parser.parse_args()
  print(f"http://127.0.0.1:{args.port}/v1")
  make_server(args.port, args.delay, args.wrong).serve_forever()
