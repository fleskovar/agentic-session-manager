"""Runs a program in a pseudo terminal. Reads one JSON object for each line on stdin, and prints one for each screen on stdout.

Input: {"keys": "..."} or {"size": [columns, rows]}. Output: the raw text since the last output, or {"exit": code}.
"""
import fcntl, json, os, pty, select, struct, sys, termios

columns, rows, *command = sys.argv[1:]
pid, terminal = pty.fork()
if pid == 0:
    os.environ['TERM'] = 'xterm-256color'
    os.execvp(command[0], command)


def resize(width, height):
    fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack('HHHH', height, width, 0, 0))


resize(int(columns), int(rows))
pending = b''
while True:
    for source in select.select([terminal, 0], [], [])[0]:
        data = b''
        try:
            data = os.read(source, 65536)
        except OSError:
            pass
        if source == terminal and not data:
            print(json.dumps({'exit': os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])}), flush=True)
            sys.exit()
        if source == terminal:
            print(json.dumps({'text': data.decode('utf8', 'replace')}), flush=True)
            continue
        if not data:
            os.kill(pid, 9)
            sys.exit()
        *lines, pending = (pending + data).split(b'\n')
        for line in lines:
            request = json.loads(line)
            if 'size' in request:
                resize(*request['size'])
            else:
                os.write(terminal, request['keys'].encode())
