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


def screen_reader(master):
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

    return see


def input_during_layout():
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 32, 90, 0, 0))
    control, release = os.pipe()
    child = subprocess.Popen(['node', REPO / 'test/terminal-confirmation-fixture.mjs', str(control)],
                             stdin=slave, stdout=slave, stderr=slave, pass_fds=(control,))
    os.close(control)
    see = screen_reader(master)
    try:
        see('Formatting the synthetic preview')
        os.write(master, b's')
        assert select.select([slave], [], [], 5)[0], 'The early save key did not reach the TTY'
        os.write(release, b'.')
        see('S  Save reviewed text')
        os.write(master, b' ')
        see('S  Save reviewed text', timeout=5)
        os.write(master, b'sr')
        see('Save accepted')
        see('R  Raise reviewed limit')
        os.write(master, b' ')
        see('R  Raise reviewed limit', timeout=5)
        os.write(master, b'r')
        see('Raise accepted')
        assert child.wait(timeout=5) == 0
    finally:
        os.close(release)
        if child.poll() is None:
            child.kill()
            child.wait(timeout=5)
        os.close(slave)
        os.close(master)


def msgvault_fixture(directory):
    archive = Path(directory) / 'archive'
    archive.mkdir()
    (archive / 'config.toml').touch()
    program = Path(directory) / 'msgvault'
    program.write_text('#!/bin/sh\nwhile [ -f "$2/hold-$4" ]; do sleep 0.05; done\nexec cat "$2/$4.json"\n')
    program.chmod(0o700)

    def reply(command, response):
        (archive / (command + '.json')).write_text(json.dumps(response))

    reply('list-accounts', [{'id': 1, 'identifier': 'relay', 'type': 'chat'}])
    reply('find-chat', {'results': [{'source_id': 1, 'conversation_id': 2, 'message_id': 3,
                                     'source_conversation_id': 'team', 'title': 'Handover'}], 'has_more': False})

    def set_message(body):
        reply('show-thread', {'conversation_id': 2, 'offset': 0, 'total': 1, 'has_more': False,
                              'messages': [{'id': 3, 'conversation_id': 2, 'source_conversation_id': 'team',
                                            'sent_at': '2025-06-03T12:00:00Z', 'body_text': body}]})

    return archive, set_message


def exercise(directory):
    profile = Path(directory) / 'profile'
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 32, 90, 0, 0))
    environment = os.environ.copy()
    server = None

    def launch():
        return subprocess.Popen(['node', CLI, '--profile', profile], env=environment,
                                stdin=slave, stdout=slave, stderr=slave)

    def opened():
        return json.loads(subprocess.check_output(['node', CLI, '--profile', profile, 'vaults', '--json']))['selected']

    def files():
        return json.loads(subprocess.check_output(['node', CLI, '--profile', profile, 'files', '--vault', opened(), '--json']))

    child = launch()
    see = screen_reader(master)

    def keys(text):
        os.write(master, text.encode())

    def still_waiting(action):
        see(action)
        keys(' ')
        see(action, timeout=5)

    def quit_browser():
        keys('q')
        see('\x1b[?1049l')
        assert child.wait(timeout=45) == 0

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
        keys(str(source) + '\rs')
        still_waiting('Save to this vault')
        assert not files()['documents']
        keys('s')
        see('Added field-note.md', timeout=180)
        keys('\r')
        see('The reference sample is blue quartz.')
        keys('\r')
        see('Commands')
        assert files()['documents'][0]['name'] == source.name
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
        assert len(files()['documents']) == 1
        drop_folder(escaped, 'Field kit/crew/log.md')
        see('Save to this vault')
        keys('s')
        see('1 file in vault', timeout=180)
        other = Path(directory) / 'Night shift'
        other_file = other / 'crew' / 'log.md'
        other_file.parent.mkdir(parents=True)
        other_file.write_text('The spare telescope lens is in the copper case.')
        drop_folder('"' + str(other) + '"', 'Night shift/crew/log.md')
        see('Save to this vault')
        keys('s')
        see('1 file in vault', timeout=180)
        docs = files()['documents']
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
        keys('/share\r')
        see('Workspace administrators')
        see('Any member of this vault')
        keys('\x1b[B\r')
        see('Paste the workspace member')
        keys('unapproved-code\ra')
        still_waiting('Approve access')
        keys('a')
        see('Paste the complete member code from the guest.')
        keys('\x1b')
        see('Files · 3')
        quit_browser()
        assert not (profile / 'endpoint.json').exists()

        used = files()['usedBytes']
        vault = next(v for v in listing['vaults'] if v['name'] == 'Field notes')
        def set_cap(amount):
            subprocess.run(['node', REPO / 'native/node_modules/bare-runtime/bin/bare',
                            REPO / 'test/set-cap-fixture.mjs', profile, vault['vaultId'], str(amount)], check=True)

        set_cap(used + 1)
        overflow = Path(directory) / 'Extra notes'
        overflow.mkdir()
        (overflow / 'late.md').write_text('The evening dispatch leaves at nine.')
        archive, set_message = msgvault_fixture(directory)
        original = 'Leave the blue notebook at the relay desk.'
        set_message(original)
        environment.update(TMPDIR=directory, MSGVAULT_HOME=str(archive),
                           PATH=directory + os.pathsep + environment['PATH'])
        see = screen_reader(master)
        child = launch()
        see('Files · 3')

        def review_increase():
            keys('/add\r')
            see('file or folder to add')
            keys(str(overflow) + '\r')
            see('Vault limit would increase')
            see('to 1 MiB.')
            see('Review capacity increase')
            keys('sr')
            see('Raise the vault limit?')
            still_waiting('Raise limit and save')

        review_increase()
        keys('\x1b')
        see('Files · 3')
        cancelled = files()
        assert cancelled['capBytes'] == used + 1 and len(cancelled['documents']) == 3

        def review_history(action):
            keys('/import msgvault\r')
            see('Local MsgVault archive directory')
            keys('\r')
            see('Choose an archive source')
            keys('\r')
            see('Find a conversation')
            keys('\r')
            see('Chat name or participant')
            keys('Handover\r')
            see('Choose a thread')
            keys('\r')
            see('Which messages?')
            hold = archive / 'hold-show-thread'
            hold.touch()
            keys('\r')
            see('Preparing the preview')
            keys('s')
            hold.unlink()
            see('1 message → Field notes')
            see(original)
            still_waiting(action)
            staged, = Path(directory).glob('peer-kb-import-*/*.md')
            assert staged.stat().st_mode & 0o077 == 0 and staged.parent.stat().st_mode & 0o077 == 0
            return staged

        staged = review_history('Review capacity increase')
        keys('s')
        see('Raise limit and save')
        keys('\x1b')
        see('Files · 3')
        after_cancel = files()
        assert not staged.parent.exists() and after_cancel['capBytes'] == used + 1
        assert {d['sourceId'] for d in after_cancel['documents']} == {d['sourceId'] for d in docs}

        staged = review_history('Review capacity increase')
        reviewed = staged.read_bytes()
        keys('s')
        see('Raise limit and save')
        set_message('The archive changed after review.')
        keys('r')
        see('Saved Handover-', timeout=180)
        saved = files()
        assert not staged.parent.exists() and saved['capBytes'] == 2 ** 20 and len(saved['documents']) == 4
        imported = next(d for d in saved['documents'] if d['name'] == staged.name)
        target = Path(directory) / 'exported-history.md'
        subprocess.run(['node', CLI, '--profile', profile, 'read', imported['sourceId'], '--vault', opened(), '--output', target],
                       check=True, stdout=subprocess.DEVNULL)
        assert original.encode() in reviewed and target.read_bytes() == reviewed
        quit_browser()

        set_cap(saved['usedBytes'])
        set_message(original)
        server = subprocess.Popen(['node', CLI, '--profile', profile, 'serve', '--json'], env=environment,
                                  stdout=subprocess.PIPE)
        assert select.select([server.stdout], [], [], 35)[0] and json.loads(server.stdout.readline())['serving']
        see = screen_reader(master)
        child = launch()
        see('Files · 4')
        staged = review_history('Save to this vault')
        assert staged.read_bytes() == reviewed
        keys('s')
        see('Saved Handover-', timeout=180)
        retried = files()
        assert not staged.parent.exists() and retried['capBytes'] == saved['usedBytes']
        assert {d['sourceId'] for d in retried['documents']} == {d['sourceId'] for d in saved['documents']}

        review_increase()
        keys('r')
        see('1 file in vault', timeout=180)
        saved = files()
        assert saved['capBytes'] == 2 ** 20 and len(saved['documents']) == 5
        quit_browser()
        assert server.poll() is None

        see = screen_reader(master)
        child = launch()
        see('Files · 5')
        endpoint = profile / 'endpoint.json'
        old_token = json.loads(endpoint.read_text())['token']
        server.terminate()
        assert server.wait(timeout=45) == 0
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            assert child.poll() is None, 'The attached browser exited when its owner stopped'
            try:
                if json.loads(endpoint.read_text())['token'] != old_token:
                    break
            except FileNotFoundError:
                pass
            time.sleep(0.05)
        else:
            raise AssertionError('The idle browser did not take ownership of the profile')
        assert len(files()['documents']) == 5
        keys('/files\r')
        see('Files · 5')
        quit_browser()
        assert not endpoint.exists()
    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=45)
        if server is not None and server.poll() is None:
            server.terminate()
            server.wait(timeout=45)
        os.close(slave)
        os.close(master)


if __name__ == '__main__':
    input_during_layout()
    with tempfile.TemporaryDirectory(prefix='peer-kb-terminal-') as tmp:
        exercise(tmp)
    print('Terminal onboarding, navigation, fresh confirmations, folder and MsgVault imports, capacity, and attached browser checks passed.')
