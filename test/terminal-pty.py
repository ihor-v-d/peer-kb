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
        see('peer-kb commands  /')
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
        folder = Path(directory) / 'Field kit'
        (folder / 'crew').mkdir(parents=True)
        (folder / 'crew' / 'log.md').write_text('The relay station is in Maynooth.')
        (folder / 'box.zip').write_bytes(b'PK\x03\x04\x00\x00')
        def drop_folder(dropped, expected):
            keys('/add\r')
            see('file or folder to add')
            keys(dropped + '\r')
            see('Share 1 file with Field notes?')
            see(expected)

        escaped = str(folder).replace(' ', '\\ ')
        drop_folder(escaped, 'Field kit/crew/log.md')
        see('Unsupported by QVAC Core')
        keys('\x1b')
        see('Commands')
        result = subprocess.check_output(['node', CLI, '--profile', profile, 'files', '--json'])
        assert len(json.loads(result)['documents']) == 1
        drop_folder(escaped, 'Field kit/crew/log.md')
        keys('s')
        see('1 file in vault', timeout=180)
        other = Path(directory) / 'Night shift'
        other_file = other / 'crew' / 'log.md'
        other_file.parent.mkdir(parents=True)
        other_file.write_text('The spare telescope lens is in the copper case.')
        drop_folder('"' + str(other) + '"', 'Night shift/crew/log.md')
        keys('s')
        see('1 file in vault', timeout=180)
        result = subprocess.check_output(['node', CLI, '--profile', profile, 'files', '--json'])
        docs = json.loads(result)['documents']
        assert {d['name'] for d in docs} == {source.name, 'Field kit/crew/log.md', 'Night shift/crew/log.md'}
        assert len({d['sourceId'] for d in docs}) == 3
        assert all(d['indexing'] == 'ready' for d in docs)
        keys('/search\r')
        see('Search this vault')
        keys('Where is the spare telescope lens?\r')
        see('Matching passages')
        keys('\r')
        see('Night shift/crew/log.md')
        see('Chunk ')
        see(other_file.read_text())
        keys('\r')
        see('Commands')
        keys('/create\r')
        see('Name your vault')
        keys('Empty control vault\r')
        see('This vault is empty')
        keys('/switch\r')
        see('Open a vault')
        listing = json.loads(subprocess.check_output(['node', CLI, '--profile', profile, 'vaults', '--json']))
        index = next(i for i, vault in enumerate(listing['vaults']) if vault['name'] == 'Field notes')
        keys('\x1b[B' * index + '\r')
        see('Files · 3')
        keys('/files\r')
        see('Files · 3')
        keys('q')
        see('\x1b[?1049l')
        assert child.wait(timeout=45) == 0
        assert not (profile / 'endpoint.json').exists()

        used = json.loads(subprocess.check_output(['node', CLI, '--profile', profile, 'files', '--json']))['usedBytes']
        vault = next(v for v in listing['vaults'] if v['name'] == 'Field notes')
        subprocess.run(['node', REPO / 'native/node_modules/bare-runtime/bin/bare',
                        REPO / 'test/set-cap-fixture.mjs', profile, vault['vaultId'], str(used + 1)], check=True)
        overflow = Path(directory) / 'Extra notes'
        overflow.mkdir()
        (overflow / 'late.md').write_text('The evening dispatch leaves at nine.')
        buffer = b''
        child = launch()
        see('Files · 3')

        def review_increase():
            keys('/add\r')
            see('file or folder to add')
            keys(str(overflow) + '\r')
            see('Vault limit would increase')
            see('to 1 MiB.')
            see('Review capacity increase')
            keys('s')
            see('Raise the vault limit?')
            see('Raise limit and save')

        review_increase()
        keys('\x1b')
        see('Files · 3')
        cancelled = json.loads(subprocess.check_output(['node', CLI, '--profile', profile, 'files', '--json']))
        assert cancelled['capBytes'] == used + 1 and len(cancelled['documents']) == 3
        review_increase()
        keys('r')
        see('1 file in vault', timeout=180)
        saved = json.loads(subprocess.check_output(['node', CLI, '--profile', profile, 'files', '--json']))
        assert saved['capBytes'] == 2 ** 20 and len(saved['documents']) == 4
        keys('q')
        see('\x1b[?1049l')
        assert child.wait(timeout=45) == 0
    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=45)
        os.close(slave)
        os.close(master)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='peer-kb-terminal-') as tmp:
        exercise(tmp)
    print('Terminal onboarding, folder drops, cancel/save, search with citation, vault switching, browsing and capacity confirmation passed.')
