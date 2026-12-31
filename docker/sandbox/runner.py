import os
import subprocess
import sys

WORK_DIR = "/tmp/work"
MAX_CODE_BYTES = 1_000_000
MAX_STDIN_BYTES = 65_536

LANGUAGE_FILES = {
    "cpp": "main.cpp",
    "python": "main.py",
    "java": "Main.java",
    "javascript": "main.js",
}


def read_exact(stream, size: int) -> bytes:
    chunks = []
    remaining = size
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def main() -> int:
    if len(sys.argv) != 2 or sys.argv[1] not in LANGUAGE_FILES:
        sys.stderr.write("Unsupported language\n")
        return 2

    language = sys.argv[1]
    os.makedirs(WORK_DIR, exist_ok=True)

    header = sys.stdin.buffer.readline(32)
    try:
        code_len = int(header.strip())
    except ValueError:
        sys.stderr.write("Invalid payload header\n")
        return 2

    if code_len < 0 or code_len > MAX_CODE_BYTES:
        sys.stderr.write("Code payload exceeds limit\n")
        return 2

    code_bytes = read_exact(sys.stdin.buffer, code_len)
    stdin_bytes = sys.stdin.buffer.read(MAX_STDIN_BYTES)

    source_path = os.path.join(WORK_DIR, LANGUAGE_FILES[language])
    stdin_path = os.path.join(WORK_DIR, "stdin.txt")

    with open(source_path, "wb") as f:
        f.write(code_bytes)
    with open(stdin_path, "wb") as f:
        f.write(stdin_bytes)

    if language == "cpp":
        binary_path = os.path.join(WORK_DIR, "main")
        compile_res = subprocess.run(
            ["g++", "-O1", "-std=c++17", source_path, "-o", binary_path],
            stdin=subprocess.DEVNULL,
            cwd=WORK_DIR,
        )
        if compile_res.returncode != 0:
            return compile_res.returncode
        cmd = [binary_path]
    elif language == "java":
        compile_res = subprocess.run(
            ["javac", "-J-Xmx128m", source_path],
            stdin=subprocess.DEVNULL,
            cwd=WORK_DIR,
        )
        if compile_res.returncode != 0:
            return compile_res.returncode
        cmd = ["java", "-Xmx128m", "-XX:ActiveProcessorCount=1", "-cp", WORK_DIR, "Main"]
    elif language == "python":
        cmd = ["python3", "-I", source_path]
    else:
        cmd = ["node", "--max-old-space-size=96", source_path]

    with open(stdin_path, "rb") as stdin_file:
        run_res = subprocess.run(cmd, stdin=stdin_file, cwd=WORK_DIR)
        return run_res.returncode


if __name__ == "__main__":
    sys.exit(main())
