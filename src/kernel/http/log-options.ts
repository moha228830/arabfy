// The HTTP server's logger with the kernel's redaction in front of it (spec 17, SEC-1). Whoever configures the logger,
// every `request.log` call goes through here: its fields are redacted, its message scrubbed, and an error is written as
// what it is and never with the words it carries (a database error repeats the values of the statement that failed).
import type { FastifyServerOptions } from 'fastify';
import { redactFields, safeError, scrubText } from '../redact.ts';

type LoggerOption = FastifyServerOptions['logger'];
type Wrapped = Exclude<LoggerOption, undefined>;
type Options = Exclude<Wrapped, boolean>;

/** The arguments of one log call, redacted: `(fields, message, ...)`, `(message)` or `(error)`. */
export function redactedArguments(args: readonly unknown[]): unknown[] {
  const [first, ...rest] = args;
  const message: unknown[] = rest.map((one) => (typeof one === 'string' ? scrubText(one) : one));
  if (first instanceof Error) return [{ err: safeError(first) }, ...message];
  if (typeof first === 'string') return [scrubText(first), ...message];
  if (typeof first === 'object' && first !== null) {
    // `req`, `res` and `err` are objects of the server's own, written by the serializers below; walking them would walk the whole socket.
    const { req, res, err, ...fields } = Object.fromEntries(Object.entries(first));
    // Fastify's own handler names a failed request by the error's words; here they are the error's name.
    if (err instanceof Error && message[0] === scrubText(err.message)) message[0] = err.name;
    const own = { ...(req === undefined ? {} : { req }), ...(res === undefined ? {} : { res }), ...(err instanceof Error ? { err } : {}) };
    return [{ ...redactFields(err instanceof Error || err === undefined ? fields : { ...fields, err }), ...own }, ...message];
  }
  return [...args];
}

/** `logger` as the server was asked to have it, wrapped; a ready-made logger object is the caller's own and is left as it is. */
export function redactingLogger(logger: LoggerOption): Wrapped {
  if (logger === undefined || logger === false) return false;
  const options: Options = logger === true ? {} : logger;
  if ('info' in options && typeof options.info === 'function') return logger;
  return {
    ...options,
    serializers: { ...options.serializers, err: safeError },
    hooks: {
      logMethod(args, method) {
        Reflect.apply(method, this, redactedArguments(args));
      },
    },
  };
}
