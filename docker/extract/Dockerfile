# The extraction image (spec 12.5, BLD-20): where a merchant's PDF, Word or Excel
# file is read. Separate from the build workshop image: no Node, no git, no engine,
# no tool client. One Python program and one pinned library.
#
#   docker build -t arabfy-extract:dev docker/extract
#
# The container that runs it has NO network at all (Docker network mode "none"),
# a read-only root, no capabilities and a memory wall; that policy is the
# platform's (src/modules/studio/infra/extract), not the image's.
FROM python:3.12-slim-bookworm

# Only the library, from the hashed requirement. `--no-deps`: pypdfium2 has none, and
# nothing else may come with it. `--only-binary`: nothing is compiled on this machine.
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --require-hashes --no-deps --only-binary=:all: \
      --target /opt/arabfy-extract/lib -r /tmp/requirements.txt \
 && rm /tmp/requirements.txt \
 && chmod -R a+rX,go-w /opt/arabfy-extract

COPY extract.py refusal.py arabic_order.py pdf_text.py office_text.py /opt/arabfy-extract/
RUN chmod 0555 /opt/arabfy-extract/*.py

# uid 1000 like the build workshop; the platform starts the container as this user.
RUN useradd --uid 1000 --no-create-home --shell /usr/sbin/nologin extract
USER 1000:1000
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONHASHSEED=random
WORKDIR /work

# The platform starts the container and runs everything else with exec.
CMD ["sleep", "infinity"]
