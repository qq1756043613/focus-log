#!/usr/bin/env python3
"""
One-click GitHub Pages deployer for Focus Log (zero external dependencies).
- First run: creates public repo, pushes main branch, enables GitHub Pages automatically.
- Next runs: commits local edits (if any) and pushes updates.
"""

import base64
import getpass
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
import webbrowser

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
TOKEN_URL = "https://github.com/settings/tokens/new?scopes=repo,gist&description=focus-log"


def run_git(args, check=True, capture=False):
    res = subprocess.run(
        ["git", *args],
        cwd=BASE_DIR,
        text=True,
        capture_output=capture,
    )
    if check and res.returncode != 0:
        if capture and res.stderr:
            print(res.stderr.strip())
        raise RuntimeError(f"git {' '.join(args)} failed (exit {res.returncode})")
    return res


def gh_api(method, path, token, payload=None):
    url = f"https://api.github.com{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("User-Agent", "focus-log-deployer")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="ignore")
        try:
            body = json.loads(raw) if raw else {}
        except Exception:
            body = {"message": raw}
        return e.code, body


def ensure_repo_and_commit():
    if not os.path.isdir(os.path.join(BASE_DIR, ".git")):
        run_git(["init", "-b", "main"])

    run_git(["add", "-A"])
    status = run_git(["status", "--porcelain"], capture=True).stdout.strip()
    if status:
        run_git(["commit", "-m", "Update focus-log"])
        print("已提交本地最新更改。")
    else:
        # Check if there is at least one commit
        head = run_git(["rev-parse", "--verify", "HEAD"], check=False, capture=True)
        if head.returncode != 0:
            run_git(["commit", "--allow-empty", "-m", "Initial commit"])


def get_origin_url():
    res = run_git(["remote", "get-url", "origin"], check=False, capture=True)
    if res.returncode == 0:
        return res.stdout.strip()
    return ""


def parse_owner_repo(url):
    m = re.search(r"github\.com[:/]([^/]+)/([^/.]+?)(?:\.git)?$", url)
    return (m.group(1), m.group(2)) if m else (None, None)


def push_with_token(token):
    auth = base64.b64encode(f"x-access-token:{token}".encode("utf-8")).decode("ascii")
    run_git(
        [
            "-c",
            f"http.https://github.com/.extraheader=Authorization: Basic {auth}",
            "push",
            "-u",
            "origin",
            "main",
        ]
    )


def main():
    print("=== 专注记录 (Focus Log) GitHub Pages 一键部署 ===\n")
    ensure_repo_and_commit()

    origin = get_origin_url()
    if origin:
        owner, repo = parse_owner_repo(origin)
        print(f"检测到已绑定远程仓库: {origin}")
        print("正在推送更新...")
        res = run_git(["push", "-u", "origin", "main"], check=False)
        if res.returncode != 0:
            print("\n直接推送失败，如需使用 Token 推送请粘贴 GitHub Token（输入不显示字符）：")
            token = getpass.getpass("GitHub Token: ").strip()
            if not token:
                sys.exit(1)
            push_with_token(token)
        if owner and repo:
            pages_url = f"https://{owner}.github.io/{repo}/"
            print(f"\n部署更新已推送！约 20~60 秒后生效：")
            print(f"  {pages_url}")
        return

    print("首次部署需要一个 GitHub Personal Access Token（需勾选 repo 和 gist 权限）。")
    print("提示：同一个 Token 等会儿也可以直接填进网页的「GitHub Gist 同步」里。\n")
    open_now = input("是否现在自动打开浏览器生成 Token？(Y/n): ").strip().lower()
    if open_now in ("", "y", "yes"):
        print(f"正在打开: {TOKEN_URL}")
        webbrowser.open(TOKEN_URL)
        print("请在网页底部点击绿色按钮 Generate token，然后复制生成的 ghp_... Token。\n")

    token = getpass.getpass("请粘贴 GitHub Token（输入时不显示，粘贴后按回车）: ").strip()
    if not token:
        print("未输入 Token，已取消。")
        sys.exit(1)

    print("\n正在验证 GitHub 账号...")
    code, user = gh_api("GET", "/user", token)
    if code != 200 or not user.get("login"):
        print(f"Token 验证失败 (HTTP {code}): {user.get('message', '请检查 Token 是否正确')}")
        sys.exit(1)

    owner = user["login"]
    print(f"已登录 GitHub: {owner}")

    repo_name = input("仓库名称（直接回车默认 focus-log）: ").strip() or "focus-log"

    print(f"\n正在创建公开仓库 {owner}/{repo_name}（个人学习数据不会上传，仅存放静态网页）...")
    code, body = gh_api(
        "POST",
        "/user/repos",
        token,
        {
            "name": repo_name,
            "description": "Minimalist daily focus hours tracker",
            "private": False,
            "auto_init": False,
        },
    )
    if code == 201:
        print("仓库创建成功。")
    elif code == 422:
        print("仓库已存在，将直接推送到该仓库。")
    else:
        print(f"创建仓库失败 (HTTP {code}): {body.get('message', body)}")
        print("请确认 Token 已勾选 repo 权限。")
        sys.exit(1)

    remote_url = f"https://github.com/{owner}/{repo_name}.git"
    run_git(["remote", "add", "origin", remote_url])

    print("正在推送代码到 GitHub...")
    push_with_token(token)

    print("正在开启 GitHub Pages...")
    p_code, p_body = gh_api(
        "POST",
        f"/repos/{owner}/{repo_name}/pages",
        token,
        {"source": {"branch": "main", "path": "/"}},
    )
    if p_code in (201, 409):
        print("GitHub Pages 已开启！")
    else:
        print(f"自动开启 Pages 返回 HTTP {p_code} ({p_body.get('message', '')})。")
        print(f"可手动前往 https://github.com/{owner}/{repo_name}/settings/pages 选择 main 分支开启。")

    pages_url = f"https://{owner}.github.io/{repo_name}/"
    print("\n==========================================")
    print("部署完成！约 30~60 秒后即可在手机和电脑访问：")
    print(f"  {pages_url}")
    print("\n跨设备同步步骤：")
    print("  1. 在电脑和手机打开上面的网址（手机可「添加到主屏幕」）")
    print("  2. 点击右上角同步图标 -> 选择「GitHub Gist（跨网络）」")
    print("  3. 粘贴刚才同一个 Token -> 点击「保存并同步」即可！")
    print("==========================================")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n已取消。")
    except Exception as exc:
        print(f"\n出错了: {exc}")
        sys.exit(1)
