"""Ограничения сокетов только для локальных проверок Q1 через PYTHONPATH."""
import ipaddress
import os
import socket
import sys

log = os.environ.get("Q1_NETWORK_LOG")


def record(event):
    with open(log, "a", encoding="ascii") as output:
        output.write(event + "\n")


def local_only(event, args):
    if event in ("socket.connect", "socket.sendto", "socket.sendmsg"):
        address = args[1]
        if not isinstance(address, tuple):
            return  # локальный IPC
        host = address[0]
    elif event in ("socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr"):
        host = args[0]
        if event == "socket.getaddrinfo" and host is not None:
            try:
                ipaddress.ip_address(host)
                return  # числовой адрес, подключение проверяется отдельно
            except ValueError:
                pass
    else:
        return
    if isinstance(host, bytes):
        host = host.decode("ascii")
    if not host or host.lower() == "localhost":
        return
    try:
        addr = ipaddress.ip_address(host)
        if addr.is_loopback or (getattr(addr, "ipv4_mapped", None) and addr.ipv4_mapped.is_loopback):
            return
    except ValueError:
        pass
    record("blocked-python")
    raise PermissionError("Q1 permits loopback only")


if log:
    record("python")
    sys.addaudithook(local_only)
