# Git setup (push to GitHub)

The repo is local on branch `main`. Once you have an empty GitHub repository URL, run:

```bash
# Option A: helper script (adds origin if missing, then pushes main with upstream)
scripts/push_to_github.sh https://github.com/<owner>/<repo>.git

# Option B: the same steps by hand
git remote add origin https://github.com/<owner>/<repo>.git
git push -u origin main
```

If `origin` already exists with a different URL, check it with `git remote -v`
and replace it with `git remote set-url origin <url>` before pushing.

Notes:
- `data/real/` and `data/runtime/` are git-ignored. Only `data/synthetic/` and small reports are tracked.
- `.env`, key/credential files, `__pycache__/` and `.pytest_cache/` are ignored (see `.gitignore`).
- Authentication: GitHub requires a personal access token or SSH key. Use the credential helper or SSH; do not put tokens in the URL.
