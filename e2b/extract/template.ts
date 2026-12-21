// The E2B template of the extraction workshop (spec §12.5, §5.4): the same contents as docker/extract/Dockerfile.
// No Node, no git, no engine, no tool client: one Python program and one pinned library installed from a hashed
// requirement. A sandbox made from it is created with NO internet access (the provider asks for it), so nothing
// here is fetched at run time and nothing can be sent out.
import { Template } from 'e2b';
import { E2B_SANDBOX_USER } from '../sandbox-user.ts';

/** The staged copy of docker/extract, next to this file. */
export const EXTRACT_CONTEXT = 'context';
export const EXTRACT_TEMPLATE_NAME = 'arabfy-extract';

export const EXTRACT_PROGRAMS = ['extract.py', 'refusal.py', 'arabic_order.py', 'pdf_text.py', 'office_text.py'] as const;
export const EXTRACT_FILES = [...EXTRACT_PROGRAMS, 'requirements.txt'] as const;

type FinalTemplate = Parameters<typeof Template.build>[0];

const staged = (name: string): string => `${EXTRACT_CONTEXT}/${name}`;

export function extractTemplate(): FinalTemplate {
  return (
    Template()
      .fromPythonImage('3.12')
      .runCmd(`mkdir -p /opt/arabfy-extract /work && chown ${E2B_SANDBOX_USER}:${E2B_SANDBOX_USER} /work`, { user: 'root' })
      .copyItems([{ src: staged('requirements.txt'), dest: '/tmp/requirements.txt', user: 'root' }])
      // Only the library, from the hashed requirement. `--no-deps`: pypdfium2 has none, and nothing else may come with it.
      // `--only-binary`: nothing is compiled on this machine.
      .runCmd(
        'pip install --no-cache-dir --require-hashes --no-deps --only-binary=:all: --target /opt/arabfy-extract/lib -r /tmp/requirements.txt && ' +
          'rm /tmp/requirements.txt && chmod -R a+rX,go-w /opt/arabfy-extract',
        { user: 'root' },
      )
      .copyItems(EXTRACT_PROGRAMS.map((name) => ({ src: staged(name), dest: `/opt/arabfy-extract/${name}`, user: 'root', mode: 0o555 })))
      .setEnvs({ PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1', PYTHONHASHSEED: 'random' })
      .setWorkdir('/work')
  );
}
