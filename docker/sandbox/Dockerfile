FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    g++ \
    python3 \
    openjdk-17-jdk-headless \
    nodejs \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --gid 10001 runner \
  && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin runner

COPY runner.py /usr/local/bin/runner.py
RUN chmod 0555 /usr/local/bin/runner.py

USER 10001:10001
WORKDIR /tmp

ENTRYPOINT ["python3", "-I", "/usr/local/bin/runner.py"]
