"""Windows input for the visible desktop pet, only when input is enabled.

Only the current keycap lights, short taps, mouse buttons, wheel direction
and normalized pad target can leave this process. No text translation, hooks,
device names, event history or disk/network output.
"""
import ctypes as c
from ctypes import wintypes as w
import json
import os
from pathlib import Path
import sys
import threading


class Device(c.Structure):
    _fields_ = [('page', w.WORD), ('usage', w.WORD), ('flags', w.DWORD), ('target', w.HWND)]


class Header(c.Structure):
    _fields_ = [('kind', w.DWORD), ('size', w.DWORD), ('device', w.HANDLE), ('param', w.WPARAM)]


class Keyboard(c.Structure):
    _fields_ = [('scan', w.WORD), ('flags', w.WORD), ('reserved', w.WORD), ('vk', w.WORD)]


class Mouse(c.Structure):
    _fields_ = [('flags', w.WORD), ('padding', w.WORD), ('buttons', w.WORD), ('wheel', c.c_short)]


class Body(c.Union):
    _fields_ = [('key', Keyboard), ('mouse', Mouse), ('storage', c.c_byte * 32)]


class Packet(c.Structure):
    _fields_ = [('header', Header), ('body', Body)]


class Lights:
    def __init__(self):
        rows = json.loads((Path(__file__).resolve().parents[1] / 'web/pet/keys.json').read_text('utf8'))
        self.slots = {scan: i for i, (_, scan) in enumerate(rows)}
        self.reset()

    def reset(self):
        # Preserve press order within a frame so the palm follows the newest cap.
        self.held = {}
        self.hits = {}
        self.buttons = self.pressed = self.scroll = 0
        self.generic = False

    def keyboard(self, key):
        if key.vk == 255 or not key.scan:
            return
        slot = None if key.flags & 6 else self.slots.get(key.scan)
        if slot is None:
            if not key.flags & 1:
                self.generic = True
        elif key.flags & 1:
            self.held.pop(slot, None)
        elif slot not in self.held:
            self.held[slot] = None
            self.hits.pop(slot, None)
            self.hits[slot] = None

    def mouse(self, m):
        for i in range(5):
            if m.buttons & (1 << (2 * i)):
                self.buttons |= 1 << i
                self.pressed |= 1 << i
            if m.buttons & (2 << (2 * i)):
                self.buttons &= ~(1 << i)
        if m.buttons & 0xC00 and m.wheel:
            self.scroll = 1 if m.wheel > 0 else -1

    def frame(self, x, y):
        result = [x, y, list(self.held), list(self.hits), self.generic,
                  self.buttons, self.pressed, self.scroll]
        self.hits.clear()
        self.generic = False
        self.pressed = self.scroll = 0
        return result


def axis(value, origin, size):
    if size <= 1:
        return 0
    return max(-1, min(1, 2 * (value - origin) / (size - 1) - 1))


def run():
    if '--input' not in sys.argv and '--check' not in sys.argv:
        return
    user = c.WinDLL('user32', use_last_error=True)
    user.CreateWindowExW.restype = w.HWND
    user.GetRawInputData.argtypes = [w.HANDLE, w.UINT, c.c_void_p, c.POINTER(w.UINT), w.UINT]
    user.SetTimer.restype = w.WPARAM
    # Keep cursor and virtual desktop bounds in physical pixels across mixed-DPI displays.
    if not hasattr(user, 'SetProcessDpiAwarenessContext') or not user.SetProcessDpiAwarenessContext(w.HANDLE(-4)):
        user.SetProcessDPIAware()
    # A private, message-only HWND avoids overwriting Chromium's device registration.
    target = user.CreateWindowExW(0, 'STATIC', '', 0, 0, 0, 0, 0, w.HWND(-3), 0, 0, 0)
    if not target:
        raise c.WinError(c.get_last_error())
    lights = Lights()

    def subscribe(enable):
        # INPUTSINK | DEVNOTIFY. The registration check removes both immediately.
        flags, sink = (0x2100, target) if enable else (1, None)
        devices = (Device * 2)(*(Device(1, usage, flags, sink) for usage in (2, 6)))
        if not user.RegisterRawInputDevices(devices, 2, c.sizeof(Device)):
            raise c.WinError(c.get_last_error())

    cursor = (0, 0)

    def emit():
        nonlocal cursor
        point = w.POINT()
        if user.GetCursorPos(c.byref(point)):
            cursor = (axis(point.x, user.GetSystemMetrics(76), user.GetSystemMetrics(78)),
                      axis(point.y, user.GetSystemMetrics(77), user.GetSystemMetrics(79)))
        print(json.dumps(lights.frame(*cursor), separators=(',', ':')), flush=True)

    if '--check' in sys.argv:
        subscribe(True)
        subscribe(False)
        return

    # Only the visible pet enables input. Pipe EOF also stops us if Electron crashes.
    if os.read(0, 1) != b'1':
        return

    def watch_parent():
        try:
            os.read(0, 1)
        finally:
            os._exit(0)

    threading.Thread(target=watch_parent, daemon=True).start()
    subscribe(True)
    emit()
    msg, packet = w.MSG(), Packet()
    timer = 0
    while user.GetMessageW(c.byref(msg), None, 0, 0) > 0:
        if msg.message == 0x113 and msg.wParam == timer:  # WM_TIMER
            user.KillTimer(None, w.WPARAM(timer))
            timer = 0
            emit()
            continue
        if msg.message == 0xFF:  # WM_INPUT
            size = w.UINT(c.sizeof(packet))
            count = user.GetRawInputData(msg.lParam, 0x10000003, c.byref(packet),
                                         c.byref(size), c.sizeof(Header))
            if count >= c.sizeof(Header) + 8:
                if packet.header.kind == 0:
                    lights.mouse(packet.body.mouse)
                elif packet.header.kind == 1:
                    lights.keyboard(packet.body.key)
            user.DispatchMessageW(c.byref(msg))
        elif msg.message == 0xFE:  # device added or removed
            lights.reset()
        else:
            user.DispatchMessageW(c.byref(msg))
            continue
        # No recurring input timer. A press and release within one tick still lights up.
        if not timer:
            timer = user.SetTimer(None, 0, 16, None)
            if not timer:
                raise c.WinError(c.get_last_error())


if __name__ == '__main__':
    run()
