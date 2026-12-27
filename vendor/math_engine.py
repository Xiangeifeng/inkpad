# -*- coding: utf-8 -*-
"""把 MathPix 返回的 LaTeX 解析成：函数图像 / 行列式，并渲染成图片。"""
import io
import math
import re

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import mathtext
import numpy as np
import sympy as sp

X = sp.Symbol("x")
Y = sp.Symbol("y")
T = sp.Symbol("t")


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
    # LaTeX 乘号 / 间距命令
    s = s.replace(r"\cdot", "*").replace(r"\times", "*")
    s = re.sub(r"\\[,;:! ]", " ", s)
    s = re.sub(r"\\(?:quad|qquad)\b", " ", s)
    s = re.sub(r"\\(?:displaystyle|textstyle)\b", "", s)
    # \sin t 这类省略括号的写法补上括号，避免去空格后变成 "sint"
    s = re.sub(
        r"\\(sin|cos|tan|arcsin|arccos|arctan|ln|log|exp|sqrt)\s+([A-Za-z])",
        r"\1(\2)", s)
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


# ---------- 参数方程 x=f(t), y=g(t) ----------
def _sympy_locals(extra=None):
    local = {
        "sin": sp.sin, "cos": sp.cos, "tan": sp.tan,
        "arcsin": sp.asin, "arccos": sp.acos, "arctan": sp.atan,
        "ln": sp.log, "log": sp.log, "exp": sp.exp, "sqrt": sp.sqrt,
        "pi": sp.pi, "E": sp.E, "t": T,
    }
    if extra:
        local.update(extra)
    return local


def _normalize_param_text(text: str) -> str:
    r"""参数方程文本归一化：去掉 $ / 围栏 / \left \right，统一不等号与乘号。"""
    s = str(text or "").strip()
    s = re.sub(r"^```[A-Za-z]*\s*", "", s)
    s = re.sub(r"\s*```$", "", s).strip()
    s = s.replace("$$", "").replace("$", "")
    s = re.sub(r"\\left|\\right", "", s)
    s = s.replace("，", ",").replace("；", ";").replace("：", ":")
    s = s.replace("∈", r" \in ")
    s = s.replace("≤", "<=").replace("⩽", "<=").replace("≥", ">=").replace("⩾", ">=")
    s = s.replace("−", "-").replace("–", "-").replace("—", "-").replace("－", "-")
    s = s.replace("，", ",").replace("（", "(").replace("）", ")")
    # cases / aligned 环境：行分隔 \\ 变成 ;
    s = re.sub(r"\\begin\{[A-Za-z*]+\}(?:\{[^}]*\})?", "", s)
    s = re.sub(r"\\end\{[A-Za-z*]+\}", "", s)
    s = s.replace("\\\\", ";")
    # 去掉外层花括号/大括号标记
    s = s.replace(r"\{", "").replace(r"\}", "")
    s = s.replace(r"\cdot", "*").replace(r"\times", "*")
    s = re.sub(r"\\[,;:! ]", " ", s)
    s = re.sub(r"\\(?:quad|qquad)\b", " ", s)
    s = re.sub(r"\\(?:displaystyle|textstyle)\b", "", s)
    return s.strip()


def _strip_optional_braces(s: str) -> str:
    """去掉包裹整个表达式的成对花括号/圆括号（仅一层）。"""
    s = s.strip()
    for _ in range(2):
        s = s.strip()
        if len(s) > 2 and s[0] == "{" and s[-1] == "}":
            depth = 0
            balanced = True
            for i, ch in enumerate(s):
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0 and i != len(s) - 1:
                        balanced = False
                        break
            if balanced:
                s = s[1:-1]
                continue
        break
    return s


def _split_param_parts(s: str):
    """在顶层（圆/花括号之外）按 , ; 或换行切分参数方程片段。"""
    parts, cur = [], []
    depth = 0
    for ch in s:
        if ch in "({[":
            depth += 1
        elif ch in ")}]":
            depth = max(0, depth - 1)
        if depth == 0 and ch in ",;\n":
            if "".join(cur).strip():
                parts.append("".join(cur).strip())
            cur = []
        else:
            cur.append(ch)
    if "".join(cur).strip():
        parts.append("".join(cur).strip())
    return parts


def _param_number(text: str, local=None):
    """把范围端点解析成有限浮点数；失败返回 None。"""
    try:
        py = latex_expr_to_python(str(text).strip())
        py = py.replace(" ", "")
        expr = sp.sympify(py, locals=local or _sympy_locals())
        if expr.free_symbols:
            return None
        val = float(sp.N(expr))
        return val if math.isfinite(val) else None
    except Exception:
        return None


def _extract_t_range(s: str):
    """从文本中提取 t 的范围，返回 (tlo, thi, 去掉范围后的文本, 是否显式给出)。"""
    le = r"(?:<=|\\le(?:q)?|\\leqslant)"

    def parse_span(lo_txt, hi_txt):
        lo = _param_number(lo_txt)
        hi = _param_number(hi_txt)
        if lo is None or hi is None or not (hi > lo):
            return None
        return lo, hi

    # 形式 1：t ∈ [a, b] / t in (a,b)
    m = re.search(
        r"t\s*(?:\\in\b|\bin\b)\s*[\[\(]\s*([^,;\]\)]+?)\s*,\s*([^,;\]\)]+?)\s*[\]\)]",
        s)
    if m:
        got = parse_span(m.group(1), m.group(2))
        if got:
            return got[0], got[1], (s[:m.start()] + " " + s[m.end():]).strip(), True

    # 形式 2：a ≤ t ≤ b / a <= t <= b / a \le t \le b
    m = re.search(
        r"(?:^|[;,\s])([^,;=<>()\[\]{}]+?)\s*" + le + r"\s*t\s*" + le +
        r"\s*([^,;=<>()\[\]{}]+)", s)
    if m:
        got = parse_span(m.group(1), m.group(2))
        if got:
            return got[0], got[1], (s[:m.start()] + " " + s[m.end():]).strip(), True
    return None, None, s, False


def _uses_trig(*exprs) -> bool:
    trig = (sp.sin, sp.cos, sp.tan, sp.asin, sp.acos, sp.atan)
    return any(e.has(f) for e in exprs for f in trig)


def parse_parametric(text):
    """解析参数方程，返回 (x_expr, y_expr, tlo, thi) 或 None。

    支持 ``x=t-t^3, y=1-t^4``、``x = sin(t); y = cos(t)``、cases 环境，
    以及 ``t∈[a,b]``、``t \\in [a,b]``、``-2≤t≤2`` 等范围写法。
    未给出范围时：含三角函数的默认 [-2π, 2π]，其余默认 [-2.5, 2.5]。
    """
    s = _normalize_param_text(text)
    if not s or "=" not in s:
        return None
    tlo, thi, s, explicit = _extract_t_range(s)
    s = _strip_optional_braces(s)
    parts = _split_param_parts(s)
    found = {}
    for part in parts:
        p = part.strip()
        m = re.match(r"^([xy])(?:\(\s*t\s*\))?\s*=\s*(.+)$", p, re.S)
        if not m:
            continue
        name, rhs = m.group(1), m.group(2).strip()
        rhs = _strip_optional_braces(rhs)
        if not rhs:
            return None
        py = latex_expr_to_python(rhs)
        try:
            expr = sp.sympify(py, locals=_sympy_locals())
        except Exception:
            return None
        if expr.free_symbols - {T}:
            return None
        found[name] = expr
    if "x" not in found or "y" not in found:
        return None
    # 允许没有任何其它未识别片段；有未识别片段也不影响两个主方程（模型可能顺带写解释）
    xe, ye = found["x"], found["y"]
    if not explicit:
        if _uses_trig(xe, ye):
            tlo, thi = float(-2 * sp.pi), float(2 * sp.pi)
        else:
            tlo, thi = -2.5, 2.5
    return xe, ye, float(tlo), float(thi)


def _robust_limits(values):
    v = np.asarray(values, dtype=float)
    v = v[np.isfinite(v)]
    if not v.size:
        return None
    lo, hi = float(np.min(v)), float(np.max(v))
    if hi - lo > 60:
        lo, hi = (float(x) for x in np.percentile(v, [2, 98]))
    if hi - lo < 1e-9:
        lo, hi = lo - 1.0, hi + 1.0
    pad = (hi - lo) * 0.08
    return lo - pad, hi + pad


def _format_t_bound(value: float) -> str:
    """把 t 端点格式化成适合标题/说明的短形式（如 -2.5 → -5/2，2π → 2\\pi）。"""
    try:
        v = float(value)
        if v and math.isclose(v / math.pi, round(v / math.pi), rel_tol=1e-9, abs_tol=1e-9):
            k = int(round(v / math.pi))
            if k == 1:
                return r"\pi"
            if k == -1:
                return r"-\pi"
            return r"%d\pi" % k
        frac = sp.Rational(v).limit_denominator(20)
        if abs(float(frac) - v) < 1e-9:
            return sp.latex(frac)
    except Exception:
        pass
    return "%g" % float(value)


def render_parametric(x_expr, y_expr, tlo, thi, samples=2000):
    """渲染参数曲线，返回 (BytesIO, "x=..., y=...")。非有限点会被跳过而不连线。"""
    if not (float(thi) > float(tlo)):
        raise ValueError("t 的范围无效")
    fx = sp.lambdify(T, x_expr, "numpy")
    fy = sp.lambdify(T, y_expr, "numpy")
    ts = np.linspace(float(tlo), float(thi), int(samples))
    with np.errstate(all="ignore"):
        xs = np.asarray(fx(ts), dtype=float)
        ys = np.asarray(fy(ts), dtype=float)
    if xs.ndim == 0:
        xs = np.full_like(ts, float(xs))
    if ys.ndim == 0:
        ys = np.full_like(ts, float(ys))
    xs, ys = np.broadcast_arrays(xs, ys)
    ok = np.isfinite(xs) & np.isfinite(ys)
    if not ok.any():
        raise ValueError("参数方程在给定范围内没有有限的取值")

    fig, ax = plt.subplots(figsize=(7.2, 5.0), dpi=150)
    try:
        # 遇到 NaN/Inf 就断开，避免跨过不连续点画出一条假线
        start = None
        for i, good in enumerate(ok):
            if good and start is None:
                start = i
            elif not good and start is not None:
                ax.plot(xs[start:i], ys[start:i], color="#2563eb", lw=2.2)
                start = None
        if start is not None:
            ax.plot(xs[start:], ys[start:], color="#2563eb", lw=2.2)

        xlim = _robust_limits(xs[ok])
        ylim = _robust_limits(ys[ok])
        if xlim:
            ax.set_xlim(*xlim)
        if ylim:
            ax.set_ylim(*ylim)
        if xlim and ylim:
            xr, yr = xlim[1] - xlim[0], ylim[1] - ylim[0]
            if xr > 0 and yr > 0 and 1 / 4 <= xr / yr <= 4:
                ax.set_aspect("equal", adjustable="box")
        ax.axhline(0, color="black", lw=0.8)
        ax.axvline(0, color="black", lw=0.8)
        ax.grid(True, alpha=0.3)
        ax.set_title(
            r"$x=%s,\ y=%s,\ t\in[%s,%s]$" % (
                sp.latex(x_expr), sp.latex(y_expr),
                _format_t_bound(tlo), _format_t_bound(thi)),
            fontsize=13)
        fig.tight_layout()
        buf = io.BytesIO()
        fig.savefig(buf, format="png", bbox_inches="tight", facecolor="white")
    finally:
        plt.close(fig)
    buf.seek(0)
    return buf, r"x=%s,\ y=%s" % (sp.latex(x_expr), sp.latex(y_expr))


# ---------- 渲染：离散点列表（AI 有时会用点列代替参数方程） ----------
_POINT_RE = re.compile(
    r"[\(\[]\s*([^,()\[\];]+?)\s*,\s*([^,()\[\];]+?)\s*[\)\]]")


def parse_points(text):
    """解析 [(x,y), (x,y), ...] 形式的点列，返回 (xs, ys) 或 None。"""
    s = _normalize_param_text(text)
    if not s:
        return None
    matches = list(_POINT_RE.finditer(s))
    if len(matches) < 2:
        return None
    # 去掉点对后剩余部分只能是分隔符、括号或少量标题性文字
    rest = _POINT_RE.sub(" ", s)
    rest = re.sub(r"[\s,;:，；：{}\[\]()]+", "", rest)
    for _ in range(3):
        rest = re.sub(r"^(?:取点|描点|点列|点|坐标|points?|plot|graph|大致画出|大致图像|图像|的|如下)",
                      "", rest, flags=re.I)
    if rest:
        return None
    xs, ys = [], []
    for m in matches:
        x = _param_number(m.group(1))
        y = _param_number(m.group(2))
        if x is None or y is None:
            return None
        xs.append(x)
        ys.append(y)
    return np.asarray(xs, dtype=float), np.asarray(ys, dtype=float)


def render_points(xs, ys) -> io.BytesIO:
    """把离散点连成折线并标出数据点。"""
    xs = np.asarray(xs, dtype=float)
    ys = np.asarray(ys, dtype=float)
    ok = np.isfinite(xs) & np.isfinite(ys)
    if not ok.any():
        raise ValueError("点列里没有有限数值")
    xs, ys = xs[ok], ys[ok]
    fig, ax = plt.subplots(figsize=(7.2, 5.0), dpi=150)
    try:
        ax.plot(xs, ys, color="#2563eb", lw=1.6, marker="o", markersize=4)
        xlim = _robust_limits(xs)
        ylim = _robust_limits(ys)
        if xlim:
            ax.set_xlim(*xlim)
        if ylim:
            ax.set_ylim(*ylim)
        ax.axhline(0, color="black", lw=0.8)
        ax.axvline(0, color="black", lw=0.8)
        ax.grid(True, alpha=0.3)
        ax.set_title("%d points" % len(xs), fontsize=13)
        fig.tight_layout()
        buf = io.BytesIO()
        fig.savefig(buf, format="png", bbox_inches="tight", facecolor="white")
    finally:
        plt.close(fig)
    buf.seek(0)
    return buf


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
    xmin/xmax/ymin/ymax 可选，指定函数/隐式图像的坐标范围。
    也支持参数方程 x=f(t), y=g(t)（t 的范围写在表达式里，缺省自动选择）。"""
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

    # 参数方程：x=f(t), y=g(t) [t∈[a,b]]。放在显式函数/隐式方程之前，
    # 因为这类文本包含两个等号和自由变量 t，显式/隐式解析都处理不了。
    param = parse_parametric(text)
    if param is not None:
        xe, ye, tlo, thi = param
        try:
            buf, _label = render_parametric(xe, ye, tlo, thi)
            info = ("参数方程 x=%s, y=%s, t∈[%s, %s]\n解析: %s"
                    % (sp.latex(xe), sp.latex(ye), ("%g" % tlo), ("%g" % thi), latex))
            return "function", buf, info
        except Exception as e:
            return "unknown", None, "参数方程渲染失败: %s" % e

    # 离散点列：[(x,y), ...]（仅在没有两个变量的表达式时兜底）
    pts = parse_points(text)
    if pts is not None:
        try:
            buf = render_points(pts[0], pts[1])
            info = "描点图（%d 个点）\n解析: %s" % (len(pts[0]), latex)
            return "function", buf, info
        except Exception as e:
            return "unknown", None, "点列渲染失败: %s" % e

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
