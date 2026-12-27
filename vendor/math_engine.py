# -*- coding: utf-8 -*-
"""把 MathPix 返回的 LaTeX 解析成：函数图像 / 行列式，并渲染成图片。"""
import io
import re

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import mathtext
import numpy as np
import sympy as sp

X = sp.Symbol("x")
Y = sp.Symbol("y")


# ---------- LaTeX 清洗 ----------
def clean_latex(text: str) -> str:
    if not text:
        return ""
    s = text.strip()
    # 去掉各种数学定界符
    s = re.sub(r"\\\[|\\\]|\\\(|\\\)", "", s)
    s = s.replace("$$", "").replace("$", "")
    s = s.strip()
    # 去掉函数前缀 y= / f(x)= 等
    s = re.sub(r"^(?:f\(x\)|y|g\(x\))\s*=\s*", "", s)
    return s.strip()


# ---------- 行列式 / 矩阵提取 ----------
def extract_matrix(latex: str):
    """返回 (rows, is_determinant) 或 None。rows 为二维字符串列表。"""
    s = latex
    patterns = [
        (r"\\begin\{vmatrix\}(.*?)\\end\{vmatrix\}", True),
        (r"\\begin\{Vmatrix\}(.*?)\\end\{Vmatrix\}", True),
        (r"\\left\|(.*?)\\right\|", True),
        (r"\\begin\{pmatrix\}(.*?)\\end\{pmatrix\}", False),
        (r"\\begin\{bmatrix\}(.*?)\\end\{bmatrix\}", False),
        (r"\\begin\{matrix\}(.*?)\\end\{matrix\}", False),
    ]
    for pat, is_det in patterns:
        m = re.search(pat, s, re.S)
        if not m:
            continue
        body = m.group(1)
        # 去掉 array 环境定义，如 {cc}
        body = re.sub(r"\\begin\{array\}\{[^}]*\}", "", body)
        body = re.sub(r"\\end\{array\}", "", body)
        body = body.replace(r"\left", "").replace(r"\right", "")
        rows_raw = re.split(r"\\\\", body)
        rows = []
        for r in rows_raw:
            r = r.strip()
            if not r:
                continue
            cells = [c.strip() for c in r.split("&")]
            rows.append(cells)
        if rows and all(len(r) == len(rows[0]) for r in rows):
            return rows, is_det
    return None


# ---------- LaTeX 表达式 -> sympy ----------
def latex_expr_to_python(s: str) -> str:
    s = s.strip()
    s = s.replace(r"\left", "").replace(r"\right", "")
    s = re.sub(r"\\begin\{[^}]*\}|\\end\{[^}]*\}", "", s)
    s = re.sub(r"\\(?:sin|cos|tan|arcsin|arccos|arctan|ln|log|exp|sqrt)", lambda m: m.group(0)[1:], s)
    s = s.replace(r"\pi", "pi").replace(r"\e", "E")

    # \frac{a}{b} -> (a)/(b)，可嵌套，循环处理
    prev = None
    while prev != s:
        prev = s
        s = re.sub(r"\\frac\{([^{}]*)\}\{([^{}]*)\}", r"(\1)/(\2)", s)
    # \dfrac / \tfrac 同理
    prev = None
    while prev != s:
        prev = s
        s = re.sub(r"\\[dt]frac\{([^{}]*)\}\{([^{}]*)\}", r"(\1)/(\2)", s)
    # \sqrt{x} -> sqrt(x)
    prev = None
    while prev != s:
        prev = s
        s = re.sub(r"\\sqrt\{([^{}]*)\}", r"sqrt(\1)", s)

    s = s.replace("*", "*")  # 占位
    s = re.sub(r"([a-zA-Z0-9\)])\^\{([^{}]+)\}", r"\1**(\2)", s)  # x^{2}
    s = re.sub(r"([a-zA-Z0-9\)])\^([a-zA-Z0-9])", r"\1**\2", s)      # x^2
    s = s.replace("{", "(").replace("}", ")")
    s = s.replace("[", "(").replace("]", ")")
    s = s.replace("−", "-").replace("×", "*").replace("÷", "/")
    s = re.sub(r"\s+", "", s)
    # 数字后紧跟字母/左括号时补乘号：2x -> 2*x, 3(x+1) -> 3*(x+1)
    s = re.sub(r"(?<=\d)([a-zA-Z(])", r"*\1", s)
    # 右括号后紧跟字母时补乘号：(1)/(2)x -> (1)/(2)*x（但不破坏 sin(x) 这类函数调用）
    s = re.sub(r"(?<=\))([a-zA-Z])", r"*\1", s)
    return s


def parse_expr(latex: str):
    s = clean_latex(latex)
    py = latex_expr_to_python(s)
    local = {
        "sin": sp.sin, "cos": sp.cos, "tan": sp.tan,
        "arcsin": sp.asin, "arccos": sp.acos, "arctan": sp.atan,
        "ln": sp.log, "log": sp.log, "exp": sp.exp, "sqrt": sp.sqrt,
        "pi": sp.pi, "E": sp.E, "x": X,
    }
    try:
        expr = sp.sympify(py, locals=local)
        if expr.free_symbols - {X}:
            return None, py
        return expr, py
    except Exception:
        return None, py


def parse_implicit(latex: str):
    """解析 x²+y²=1 这类隐式方程，返回 lhs-rhs 的 sympy 表达式（仅含 x、y）。"""
    s = clean_latex(latex)
    if s.count("=") != 1:
        return None
    lhs, rhs = s.split("=", 1)
    py_l = latex_expr_to_python(lhs)
    py_r = latex_expr_to_python(rhs)
    local = {
        "sin": sp.sin, "cos": sp.cos, "tan": sp.tan,
        "arcsin": sp.asin, "arccos": sp.acos, "arctan": sp.atan,
        "ln": sp.log, "log": sp.log, "exp": sp.exp, "sqrt": sp.sqrt,
        "pi": sp.pi, "E": sp.E, "x": X, "y": Y,
    }
    try:
        expr = sp.sympify(f"({py_l}) - ({py_r})", locals=local)
    except Exception:
        return None
    if expr.free_symbols - {X, Y} or not (expr.free_symbols & {X, Y}):
        return None
    return expr


# ---------- 渲染：行列式 ----------
def render_determinant(rows, is_det: bool, value=None) -> io.BytesIO:
    """用文本 + 竖线/括号绘制矩阵，不依赖 mathtext 的 \\begin 环境。"""
    sym_rows = []
    for r in rows:
        row = []
        for c in r:
            expr, _ = parse_expr(c)
            row.append(expr if expr is not None else sp.Symbol(c.replace("\\", "")))
        sym_rows.append(row)

    nrows, ncols = len(sym_rows), len(sym_rows[0])
    has_value = is_det and value is not None
    fig_w = 1.2 + 1.0 * ncols
    fig_h = 1.0 + 0.9 * nrows + (1.0 if has_value else 0)
    fig = plt.figure(figsize=(fig_w, fig_h), dpi=150)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, fig_w)
    ax.set_ylim(0, fig_h)
    ax.axis("off")

    dx, dy = 1.0, 0.9
    cx = fig_w / 2.0
    total_w = (ncols - 1) * dx
    x_start = cx - total_w / 2.0
    y_top = fig_h - 0.7 - (1.0 if has_value else 0)

    for r in range(nrows):
        for c in range(ncols):
            ax.text(x_start + c * dx, y_top - r * dy, "$%s$" % sp.latex(sym_rows[r][c]),
                    ha="center", va="center", fontsize=26)

    if is_det:
        lx = x_start - 0.35
        rx = x_start + total_w + 0.35
        y_bot = y_top - (nrows - 1) * dy - 0.45
        y_hi = y_top + 0.45
        ax.plot([lx, lx], [y_bot, y_hi], color="black", lw=2.0)
        ax.plot([rx, rx], [y_bot, y_hi], color="black", lw=2.0)
    else:
        # 圆括号，用文本符号绘制
        lx = x_start - 0.5
        rx = x_start + total_w + 0.5
        ax.text(lx, (y_top + y_top - (nrows-1)*dy)/2, "(", ha="center", va="center",
                fontsize=26 * nrows)
        ax.text(rx, (y_top + y_top - (nrows-1)*dy)/2, ")", ha="center", va="center",
                fontsize=26 * nrows)

    if has_value:
        ax.text(cx, 0.55, r"$= %s$" % sp.latex(value), ha="center", va="center",
                fontsize=26, color="#c0392b")

    buf = io.BytesIO()
    fig.savefig(buf, format="png", facecolor="white")
    plt.close(fig)
    buf.seek(0)
    return buf


# ---------- 渲染：函数图像 ----------
def render_function(expr, xmin=-10.0, xmax=10.0, ymin=None, ymax=None) -> io.BytesIO:
    f = sp.lambdify(X, expr, "numpy")
    xs = np.linspace(xmin, xmax, 2000)
    with np.errstate(all="ignore"):
        ys = f(xs)
    ys = np.asarray(ys, dtype=float)
    if np.isscalar(ys):
        ys = np.full_like(xs, float(ys))

    fig, ax = plt.subplots(figsize=(7.2, 5.0), dpi=150)
    ax.plot(xs, ys, color="#2563eb", lw=2.2, label="$y=%s$" % sp.latex(expr))
    ax.axhline(0, color="black", lw=0.8)
    ax.axvline(0, color="black", lw=0.8)
    ax.grid(True, alpha=0.3)
    ax.set_xlim(xmin, xmax)
    if ymin is not None and ymax is not None and ymax > ymin:
        ax.set_ylim(ymin, ymax)
    else:
        finite = ys[np.isfinite(ys)]
        if finite.size:
            lo = max(np.min(finite), -50)
            hi = min(np.max(finite), 50)
            if hi - lo > 0.5:
                ax.set_ylim(lo - 1, hi + 1)
    ax.legend(loc="best")
    fig.tight_layout()
    buf = io.BytesIO()
    fig.savefig(buf, format="png", bbox_inches="tight", facecolor="white")
    plt.close(fig)
    buf.seek(0)
    return buf, sp.latex(expr)


# ---------- 渲染：隐式方程（如 x^2+y^2=1） ----------
def render_implicit(expr, xmin=-10.0, xmax=10.0, ymin=-10.0, ymax=10.0) -> io.BytesIO:
    f = sp.lambdify((X, Y), expr, "numpy")
    xs = np.linspace(xmin, xmax, 400)
    ys = np.linspace(ymin, ymax, 400)
    XX, YY = np.meshgrid(xs, ys)
    with np.errstate(all="ignore"):
        ZZ = f(XX, YY)
    ZZ = np.asarray(ZZ, dtype=float)
    # 截断极端值，避免 contour 因无穷大/NaN 失败
    ZZ = np.clip(np.nan_to_num(ZZ, nan=1e9, posinf=1e9, neginf=-1e9), -1e6, 1e6)

    fig, ax = plt.subplots(figsize=(7.2, 5.0), dpi=150)
    if np.nanmin(ZZ) <= 0 <= np.nanmax(ZZ):
        ax.contour(XX, YY, ZZ, levels=[0], colors=["#2563eb"], linewidths=2.2)
    ax.axhline(0, color="black", lw=0.8)
    ax.axvline(0, color="black", lw=0.8)
    ax.grid(True, alpha=0.3)
    ax.set_xlim(xmin, xmax)
    ax.set_ylim(ymin, ymax)
    ax.set_title("$%s$" % sp.latex(expr), fontsize=14)
    fig.tight_layout()
    buf = io.BytesIO()
    fig.savefig(buf, format="png", bbox_inches="tight", facecolor="white")
    plt.close(fig)
    buf.seek(0)
    return buf, sp.latex(expr)


# ---------- 总入口 ----------
def render_latex(latex: str, fontsize: int = 24, dpi: int = 160, color: str = "#1f2937") -> io.BytesIO:
    """把 LaTeX 公式排成白底图片（matplotlib mathtext，本地渲染、不联网）。

    与 process() 的区别：不解析函数、不画坐标图，只做公式排版，适合公式卡片。
    矩阵/行列式等 mathtext 不支持的环境由调用方回退到 process()。
    """
    s = str(latex or "").strip()
    for _ in range(4):
        prev = s
        s = re.sub(r"^```[A-Za-z]*\s*", "", s)
        s = re.sub(r"\s*```$", "", s).strip()
        if len(s) > 4 and s.startswith("$$") and s.endswith("$$"):
            s = s[2:-2].strip()
        elif len(s) > 2 and s.startswith("$") and s.endswith("$"):
            s = s[1:-1].strip()
        s = re.sub(r"^\\\[(.*)\\\]$", r"\1", s, flags=re.S).strip()
        s = re.sub(r"^\\\((.*)\\\)$", r"\1", s, flags=re.S).strip()
        if s == prev:
            break
    if not s:
        raise ValueError("空公式")
    display = "$" + s + "$"
    fig = plt.figure(figsize=(0.01, 0.01), dpi=dpi)
    try:
        fig.text(0, 0, display, fontsize=fontsize, color=color)
        buf = io.BytesIO()
        fig.savefig(buf, format="png", bbox_inches="tight", pad_inches=0.18, facecolor="white")
    finally:
        plt.close(fig)
    buf.seek(0)
    return buf


def process(text: str, xmin=None, xmax=None, ymin=None, ymax=None):
    """返回 (kind, image_buffer, info)。kind: determinant / matrix / function / unknown
    xmin/xmax/ymin/ymax 可选，指定函数/隐式图像的坐标范围。"""
    latex = clean_latex(text)
    if not latex:
        return "unknown", None, "空结果"
    xlo, xhi = (float(xmin), float(xmax)) if xmin is not None and xmax is not None and float(xmax) > float(xmin) else (-10.0, 10.0)
    ylo, yhi = (float(ymin), float(ymax)) if ymin is not None and ymax is not None and float(ymax) > float(ymin) else (None, None)

    mat = extract_matrix(latex)
    if mat:
        rows, is_det = mat
        value = None
        if is_det:
            sym_rows = []
            for r in rows:
                row = []
                for c in r:
                    expr, _ = parse_expr(c)
                    row.append(expr if expr is not None else sp.Symbol(c.replace("\\", "")))
                sym_rows.append(row)
            try:
                value = sp.Matrix(sym_rows).det()
            except Exception as e:
                value = sp.Symbol("?")
        buf = render_determinant(rows, is_det, value)
        kind = "determinant" if is_det else "matrix"
        info = (str(value) if is_det else "矩阵") + "\n" + latex
        return kind, buf, info

    expr, py = parse_expr(latex)
    if expr is not None:
        buf, elatex = render_function(expr, xlo, xhi, ylo, yhi)
        return "function", buf, "y=%s\n解析: %s" % (elatex, latex)

    imp = parse_implicit(latex)
    if imp is not None:
        try:
            buf, elatex = render_implicit(imp, xlo, xhi, ylo if ylo is not None else -10.0, yhi if yhi is not None else 10.0)
            return "function", buf, "隐函数 %s = 0\n解析: %s" % (elatex, latex)
        except Exception as e:
            return "unknown", None, "隐函数渲染失败: %s" % e

    return "unknown", None, latex
