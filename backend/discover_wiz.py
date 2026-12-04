import socket, json, time
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
s.settimeout(0.5)
msg = json.dumps({"method":"getSystemConfig","params":{}}).encode()
for _ in range(3):
    s.sendto(msg, ("192.168.0.255", 38899))
    time.sleep(0.2)
seen = {}
end = time.time() + 3
while time.time() < end:
    try:
        data, addr = s.recvfrom(4096)
        seen[addr[0]] = data.decode()
    except socket.timeout:
        pass
for ip, d in seen.items():
    print(ip, d)
print("found", len(seen))
