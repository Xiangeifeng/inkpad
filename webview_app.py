# -*- coding: utf-8 -*-
"""InkPad 桌面应用：用 pywebview 创建原生窗口（内嵌 WebView2），不再依赖浏览器。
由 pythonw.exe 运行（无控制台窗口），也可由快捷方式直接调用。
"""
import os
import socket
import subprocess
import sys
import threading
import time

import webview

BASE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("INKPAD_PORT", "8765"))
URL = f"http://127.0.0.1:{PORT}/"
SERVER = os.path.join(BASE, "server.py")
ICON = os.path.join(BASE, "icon.ico")


def port_alive(host="127.0.0.1", port=PORT, timeout=1.0):
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def start_server():
    if port_alive():
        return True
    pyw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
    if not os.path.exists(pyw):
        pyw = sys.executable
    try:
        subprocess.Popen(
            [pyw, SERVER],
            cwd=BASE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            close_fds=True,
        )
    except Exception as e:
        print("启动服务失败:", e)
        return False
    for _ in range(60):
        if port_alive():
            return True
        time.sleep(0.25)
    return False


def main():
    start_server()
    window = webview.create_window(
        title="InkPad · 智能手写笔记",
        url=URL,
        width=1440,
        height=900,
        min_size=(800, 600),
        text_select=False,
    )
    webview.start(debug=False, icon=ICON)


if __name__ == "__main__":
    main()
