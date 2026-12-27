---
name: Bug report
about: Report something that isn't working correctly
labels: bug
---

## What happened

A clear description of the bug.

## Steps to reproduce

1. Go to '...'
2. Click on '...'
3. See error

## Expected behavior

What you expected to happen.

## Environment

- OS: (e.g. Ubuntu 24.04, Raspberry Pi OS)
- Browser: (e.g. Chrome 123, Firefox 124)
- Homeio version: (check Settings → About or the install log)
- Deployment: (Docker / install script / dev mode)

You can also attach the diagnostic report from Settings → About. Review it before sharing; it contains environment and tool availability information, not logs or settings.

## Logs or screenshots

Paste any relevant logs or screenshots here. With the install script, get the server logs with `sudo journalctl -u home-server --since "1 hour ago"`. With Docker, use `docker logs homeio`.
