# -*- coding: utf-8 -*-
"""InkPad 桌面启动器：后台启动本地服务（无黑窗），用 Edge 应用模式打开独立窗口。
由 pythonw.exe 运行（无控制台窗口），也可由快捷方式直接调用。
"""
import os
import socket
import subprocess
import sys
import time
import webbrowser

BASE = os.path.dirname(os.path.abspath(__file__))
PORT = 8765
URL = f"http://127.0.0.1:{PORT}/"
SERVER = os.path.join(BASE, "server.py")
EDGE_CANDIDATES = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]


def port_alive(host="127.0.0.1", port=PORT, timeout=1.0):
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def start_server():
    """用 pythonw 启动服务（无窗口），返回是否成功启动。"""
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
    # 等服务真正监听
    for _ in range(60):
        if port_alive():
            return True
        time.sleep(0.25)
    return False


def find_edge():
    for p in EDGE_CANDIDATES:
        if os.path.exists(p):
            return p
    return None


def open_app_window():
    edge = find_edge()
    if edge:
        # 使用默认浏览器配置（与浏览器共用同一份 localStorage 笔记数据）
        try:
            subprocess.Popen([
                edge,
                f"--app={URL}",
                "--window-size=1440,900",
                "--no-first-run",
                "--disable-features=msEdgeFirstRunExperience",
            ], close_fds=True)
            return True
        except Exception:
            pass
    # 兜底：系统默认浏览器
    try:
        webbrowser.open(URL)
        return True
    except Exception:
        return False


def main():
    ok = start_server()
    if not ok:
        # 服务没起来也尝试打开，页面会提示
        pass
    open_app_window()


if __name__ == "__main__":
    main()
