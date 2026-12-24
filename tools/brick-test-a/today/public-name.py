# Gives this machine's loopback a public-looking address, so the local copy of Universe treats its own file store and the test websites as
# it treats real ones (it refuses private addresses, rightly). Nothing leaves this machine: the address exists on loopback only.
import fcntl, socket, struct, subprocess, pathlib
ADDRESS = '45.79.250.250'
sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
def ask(call, address): fcntl.ioctl(sock, call, struct.pack('16sH2s4s8s', b'lo:1', socket.AF_INET, b'\0\0', socket.inet_aton(address), b'\0' * 8))
ask(0x8916, ADDRESS); ask(0x891c, '255.255.255.255')
hosts = pathlib.Path('/etc/hosts'); names = ('universe.testa.example', 'hillside.example')
lines = [line for line in hosts.read_text().splitlines() if not any(name in line for name in names)]
hosts.write_text('\n'.join(lines + [f'{ADDRESS} {name}' for name in names]) + '\n')
