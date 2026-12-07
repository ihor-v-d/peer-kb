"""Exercise the real interactive entry point on macOS and Linux."""
import fcntl
import json
import os
from pathlib import Path
import pty
import select
import struct
import subprocess
import tempfile
import termios
import time

REPO = Path(__file__).resolve().parents[1]
CLI = REPO / 'bin' / 'peer-kb.js'


def exercise(directory):
    profile = Path(directory) / 'profile'
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 32, 90, 0, 0))
    def launch():
        return subprocess.Popen(['node', CLI, '--profile', profile], stdin=slave, stdout=slave, stderr=slave)

    child = launch()
    buffer = b''

    def see(text, timeout=35):
        nonlocal buffer
        end = time.monotonic() + timeout
        while text.encode() not in buffer:
            if time.monotonic() >= end:
                raise AssertionError(f'Expected {text!r}. Last screen: {buffer[-900:]!r}')
            if select.select([master], [], [], 0.25)[0]:
                buffer += os.read(master, 65536)
        buffer = buffer.split(text.encode(), 1)[1]

    def keys(text):
        os.write(master, text.encode())

    try:
        see('Create a vault')
        keys('\r')
        see('Name your vault')
        keys('Field notes\r')
        see('Add your first file')
        keys('/')
        see('Command  /')
        keys('add\r')
        see('Path to the file')
        source = Path(directory) / 'field-note.md'
        source.write_text('The reference sample is blue quartz.')
        keys(str(source) + '\r')
        see('Save to this vault')
        keys('s')
        see('Added field-note.md', timeout=180)
        keys('\r')
        see('The reference sample is blue quartz.')
        keys('\r')
        see('Commands')
        result = subprocess.check_output(['node', CLI, '--profile', profile, 'files', '--json'])
        assert json.loads(result)['documents'][0]['name'] == source.name
        keys('q')
        see('\x1b[?1049l')
        assert child.wait(timeout=45) == 0
        assert not (profile / 'endpoint.json').exists()

    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=45)
        os.close(slave)
        os.close(master)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='peer-kb-terminal-') as tmp:
        exercise(tmp)
    print('Terminal onboarding, file import and browsing passed.')
