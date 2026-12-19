// The session drives one turn of dsh the way dsh's own browser client does
// (moved from nobel src/engines/dsh/session.ts): follow, prompt, read events,
// answer approvals, notice a question, stop on a signal. Run against a scripted
// dsh; the real one is exercised by engine-contract.test.ts.
import { describe, expect, it } from 'vitest';
import { DshSession } from '../../src/modules/studio/infra/engine/session.ts';
import { listOf, recordOf, textOf } from '../../src/modules/studio/infra/engine/json.ts';
import { FakeDsh } from '../support/fake-dsh.ts';

const noGrace = { cancelGraceMs: 20 };

async function openSession(dsh: FakeDsh): Promise<DshSession> {
  return DshSession.open(dsh, '/workspace/theme');
}

describe('DshSession', () => {
  it('opens the event stream before creating the session, in that order', async () => {
    const dsh = new FakeDsh();
    const session = await openSession(dsh);
    expect(dsh.opened).toEqual(['$events']);
    expect(dsh.called('session/create')[0]?.args).toEqual({ request: { cwd: '/workspace/theme' } });
    expect(session.sessionId).toBe('sess-1');
  });

  it('sends the words verbatim as a queued prompt and reads the turn to its end', async () => {
    const dsh = new FakeDsh();
    const session = await openSession(dsh);
    const said: string[] = [];
    const calls: string[] = [];
    const results: [string, boolean][] = [];
    dsh.onPrompt = (requestId) => {
      dsh.startTurn(requestId);
      dsh.event('assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'جاري البناء' }] } });
      dsh.event('tool/call', { turn: 1, callId: 'c1', name: 'write', arguments: '{"file_path":"sections/hero.liquid"}' });
      dsh.event('tool/result', { turn: 1, message: { toolCallId: 'c1', isError: false } });
      dsh.endTurn(1);
    };
    const result = await session.run('ابنِ متجر عطور', {
      say: (text) => said.push(text),
      call: (name, args) => calls.push(`${name} ${args}`),
      result: (tool, isError) => results.push([tool, isError]),
    }, new AbortController().signal);

    expect(result).toEqual({ end: 'completed' });
    const prompt = recordOf(dsh.called('session/prompt')[0]?.args['request']);
    expect(prompt['mode']).toBe('queue');
    expect(textOf(recordOf(listOf(prompt['content'])[0])['text'])).toBe('ابنِ متجر عطور');
    expect(said).toEqual(['جاري البناء']);
    expect(calls).toEqual(['write {"file_path":"sections/hero.liquid"}']);
    expect(results).toEqual([['write', false]]);
  });

  it('ignores a turn that is not the one this prompt started', async () => {
    const dsh = new FakeDsh();
    const session = await openSession(dsh);
    const said: string[] = [];
    dsh.onPrompt = (requestId) => {
      // Another turn's chatter first, then ours.
      dsh.event('turn/start', { turn: 7 });
      dsh.event('user/message', { turn: 7, source: { rpcId: 'someone-else' } });
      dsh.event('assistant/message', { turn: 7, message: { content: [{ type: 'text', text: 'not ours' }] } });
      dsh.event('turn/end', { turn: 7, reason: { kind: 'completed' } });
      dsh.startTurn(requestId, 8);
      dsh.event('assistant/message', { turn: 8, message: { content: [{ type: 'text', text: 'ours' }] } });
      dsh.endTurn(8);
    };
    const result = await session.run('x', { say: (t) => said.push(t), call: () => undefined }, new AbortController().signal);
    expect(result.end).toBe('completed');
    expect(said).toEqual(['ours']);
  });

  it('answers its own approvals "allowed-once" and releases another session\'s', async () => {
    const dsh = new FakeDsh();
    const session = await openSession(dsh);
    dsh.onPrompt = (requestId) => {
      dsh.startTurn(requestId);
      dsh.waterfall('approval/request', {}, 'sess-1', 'e-own');
      dsh.waterfall('approval/request', {}, 'sess-other', 'e-other');
      dsh.endTurn(1);
    };
    await session.run('x', { say: () => undefined, call: () => undefined }, new AbortController().signal);
    const answers = dsh.called('$events/result').map((c) => c.args);
    expect(answers).toContainEqual({ clientId: 'client-1', eventId: 'e-own', outcome: { kind: 'result', value: 'allowed-once' } });
    expect(answers).toContainEqual({ clientId: 'client-1', eventId: 'e-other', outcome: { kind: 'next' } });
  });

  it('ends the run with the question when dsh asks the merchant, and does not answer it', async () => {
    const dsh = new FakeDsh();
    const session = await openSession(dsh);
    dsh.onPrompt = (requestId) => {
      dsh.startTurn(requestId);
      dsh.waterfall('user-questions/request', {
        questions: [{ id: 'q1', question: 'أي لون تفضّل؟', options: [{ label: 'ذهبي' }, { label: 'فضي', description: 'بارد' }] }],
      });
    };
    const result = await session.run('x', { say: () => undefined, call: () => undefined }, new AbortController().signal);
    expect(result.end).toBe('question');
    expect(result.questions).toEqual([
      { id: 'q1', question: 'أي لون تفضّل؟', options: [{ label: 'ذهبي' }, { label: 'فضي', description: 'بارد' }], multiSelect: false },
    ]);
    expect(dsh.called('$events/result').filter((c) => c.args['outcome'] !== undefined && JSON.stringify(c.args).includes('q1'))).toEqual([]);
  });

  it('reads an error ending with its message', async () => {
    const dsh = new FakeDsh();
    const session = await openSession(dsh);
    dsh.onPrompt = (requestId) => {
      dsh.startTurn(requestId);
      dsh.endTurn(1, { kind: 'error', error: { message: '429 Too Many Requests' } });
    };
    const result = await session.run('x', { say: () => undefined, call: () => undefined }, new AbortController().signal);
    expect(result).toEqual({ end: 'error', detail: '429 Too Many Requests' });
  });

  it('asks dsh to cancel on a signal, and ends aborted even if dsh never answers', async () => {
    const dsh = new FakeDsh();
    const session = await DshSession.open(dsh, '/workspace/theme', noGrace);
    const controller = new AbortController();
    dsh.onPrompt = (requestId) => {
      dsh.startTurn(requestId);
      setTimeout(() => { controller.abort(); }, 5);
    };
    const result = await session.run('x', { say: () => undefined, call: () => undefined }, controller.signal);
    expect(result.end).toBe('aborted');
    expect(dsh.called('session/cancel')).toHaveLength(1);
  });

  it('does not send a prompt when the signal was already aborted', async () => {
    const dsh = new FakeDsh();
    const session = await openSession(dsh);
    const result = await session.run('x', { say: () => undefined, call: () => undefined }, AbortSignal.abort());
    expect(result.end).toBe('aborted');
    expect(dsh.called('session/prompt')).toEqual([]);
  });

  it('reports a stream that ended before the turn did as lost', async () => {
    const dsh = new FakeDsh();
    const session = await openSession(dsh);
    dsh.onPrompt = (requestId) => {
      dsh.startTurn(requestId);
      dsh.sock.end('session/follow');
    };
    const result = await session.run('x', { say: () => undefined, call: () => undefined }, new AbortController().signal);
    expect(result.end).toBe('lost');
  });

  it('stops a turn that outlives its ceiling', async () => {
    const dsh = new FakeDsh();
    const session = await DshSession.open(dsh, '/workspace/theme', noGrace);
    dsh.onPrompt = (requestId) => { dsh.startTurn(requestId); };
    const result = await session.run('x', { say: () => undefined, call: () => undefined }, new AbortController().signal, 30);
    expect(result.end).toBe('capped');
    expect(dsh.called('session/cancel')).toHaveLength(1);
  });
});
