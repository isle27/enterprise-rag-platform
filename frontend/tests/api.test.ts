import { expect, test, vi } from 'vitest';
import { events, ms, request, stream } from '../src/api';

function body(...parts: string[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({start(controller) {
    for (const part of parts) controller.enqueue(encoder.encode(part));
    controller.close();
  }});
}

test('parses split streaming frames', async () => {
  const observed = [];
  for await (const event of events(body('data: {"type":"del', 'ta","text":"abc"}\n\n: keep-alive\n\ndata: {"type":"done"}\n\n'))) {
    observed.push(event);
  }
  expect(observed).toEqual([{type:'delta',text:'abc'},{type:'done'}]);
});

test('rejects incomplete streams and error events', async () => {
  const fetch = vi.spyOn(globalThis,'fetch');
  try {
    fetch.mockResolvedValueOnce(new Response(body('data: {"type":"delta"}\n\n')));
    await expect(stream('/chat', {}, vi.fn())).rejects.toThrow('before completion');
    fetch.mockResolvedValueOnce(new Response(body('data: {"type":"error","detail":"OpenRouter unavailable"}\n\n')));
    await expect(stream('/chat', {}, vi.fn())).rejects.toThrow('OpenRouter unavailable');
  } finally {fetch.mockRestore();}
});

test('surfaces API validation and formats measured latency', async () => {
  const fetch = vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(new Response(
    JSON.stringify({detail:[{msg:'Missing required field'}]}), {status:422}));
  try {await expect(request('/bases')).rejects.toThrow('Missing required field');}
  finally {fetch.mockRestore();}
  expect(ms(null)).toBe('—');
  expect(ms(1200)).toBe('1.20 s');
});
