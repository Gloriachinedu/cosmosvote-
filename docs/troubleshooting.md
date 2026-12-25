# Troubleshooting Guide

Common local development errors and how to fix them.

This guide is updated based on support questions in [GitHub Discussions](https://github.com/org/repo/discussions). If you hit an error that isn't covered here, please search Discussions first and open a new discussion if you can't find an answer.

---

## 1. Rust WASM target not installed

**Symptom**

```
error[E0463]: can't find crate for `core`
  = note: the `wasm32-unknown-unknown` target may not be installed
```

or

```
error: failed to run custom build command for `...`
target wasm32-unknown-unknown is not installed
```

**Cause**

The Rust toolchain is installed, but the WebAssembly compilation target used by the contracts is not. `rustup` installs only the host target by default.

**Solution**

```bash
rustup target add wasm32-unknown-unknown
```

Verify it is installed:

```bash
rustup target list --installed
```

You should see `wasm32-unknown-unknown` in the output. If you use a pinned toolchain (e.g. via `rust-toolchain.toml`), run the command inside the repository root so it applies to the correct toolchain.

---

## 2. Stellar CLI not found

**Symptom**

```
bash: stellar: command not found
```

or

```
Error: stellar CLI is required but was not found in PATH
```

**Cause**

The Stellar CLI is either not installed, or its install directory (usually `~/.cargo/bin`) is not on your `PATH`.

**Solution**

Install the CLI:

```bash
cargo install --locked stellar-cli
```

Then make sure Cargo's bin directory is on your `PATH`:

```bash
export PATH="$HOME/.cargo/bin:$PATH"
```

Add that line to your shell profile (`~/.bashrc`, `~/.zshrc`, or `~/.config/fish/config.fish`) so it persists across sessions. Confirm with:

```bash
stellar --version
```

---

## 3. Stellar CLI version mismatch

**Symptom**

```
Error: unsupported CLI version: found 21.0.0, expected >= 22.0.0
```

or contract deployment/invocation fails with unexpected argument or unknown subcommand errors after a CLI upgrade.

**Cause**

The installed `stellar` binary is older (or newer) than the version the project expects. This commonly happens when the CLI was installed a while ago, or when multiple copies exist on `PATH`.

**Solution**

Check the version and where it lives:

```bash
stellar --version
which -a stellar
```

Update to the expected version:

```bash
cargo install --locked stellar-cli --force
```

If `which -a stellar` shows more than one binary, remove or reorder the stale one so the Cargo-installed binary wins. After upgrading, re-run any local network setup steps, since the CLI's local network configuration format can change between major versions.

---

## 4. Docker port conflict (port already in use)

**Symptom**

```
Error response from daemon: driver failed programming external connectivity on endpoint ...:
Bind for 0.0.0.0:8000 failed: port is already allocated
```

or

```
docker: Error response from daemon: Ports are not available: exposing port TCP 0.0.0.0:8000 -> 0.0.0.0:0: listen tcp 0.0.0.0:8000: bind: address already in use
```

**Cause**

Another process — often a previous container that wasn't stopped, or a local dev server — is already listening on the port the service needs (commonly `8000` for the RPC/API, `5432` for Postgres, or `3000` for the frontend).

**Solution**

Find what is holding the port:

```bash
# macOS / Linux
lsof -i :8000

# Linux alternative
ss -ltnp | grep :8000
```

Stop the conflicting process, or stop stale containers:

```bash
docker compose down
docker ps -a
```

If you need to keep the other process running, override the host port in your `.env` or compose override file, for example `API_PORT=8001`, and update any client configuration that points at the old port.

---

## 5. RPC connection refused

**Symptom**

```
Error: error sending request for url (http://localhost:8000/soroban/rpc)
  Caused by: Connection refused (os error 111)
```

or the frontend shows a network error / "failed to fetch" when calling the RPC endpoint.

**Cause**

The local RPC service is not running, has not finished starting, or is listening on a different host/port than the client is configured to use. Inside Docker, `localhost` refers to the container itself, not the host.

**Solution**

1. Confirm the service is up and healthy:

   ```bash
   docker compose ps
   docker compose logs -f rpc
   ```

2. Wait for the health check to pass — the RPC can take several seconds to become ready after the container starts.

3. Verify the endpoint responds:

   ```bash
   curl -s http://localhost:8000/soroban/rpc -H 'Content-Type: application/json' \
     -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}'
   ```

4. Check that the URL your client uses matches the published port. From another container, use the service name (`http://rpc:8000/soroban/rpc`) instead of `localhost`.

---

## 6. Docker daemon not running / WSL integration disabled

**Symptom**

```
Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?
```

or, on Windows with WSL, `docker` works in PowerShell but not inside your WSL shell.

**Cause**

The Docker daemon (Docker Desktop, or `dockerd` on Linux) is not started, or — on Windows — the WSL distribution is not enabled in Docker Desktop's integration settings.

**Solution**

- **macOS / Windows:** start Docker Desktop and wait for the whale icon to stop animating.
- **Linux:** start the service and enable it at boot:

  ```bash
  sudo systemctl start docker
  sudo systemctl enable docker
  ```

- **Windows + WSL:** open Docker Desktop → **Settings → Resources → WSL Integration**, enable integration for your distribution, then click **Apply & Restart**. Restart your WSL shell afterwards.

Verify with:

```bash
docker info
```

---

## 7. Permission denied on `target/`

**Symptom**

```
error: failed to write to `target/...`
Permission denied (os error 13)
```

or

```
warning: failed to create directory `target/debug`
```

**Cause**

The `target/` directory was created by a different user — typically because you previously ran a build inside a container as root, or with `sudo`. The files are owned by that user and your normal account cannot write to them.

**Solution**

Remove the directory and rebuild as your own user:

```bash
sudo rm -rf target
cargo build
```

Avoid running `cargo` or `docker compose` with `sudo`. If a container writes into a bind-mounted directory, make sure it runs as your UID/GID (many compose files support a `user:` field) rather than root.

---

## 8. CRLF line endings in scripts

**Symptom**

```
bash: ./scripts/deploy.sh: /bin/bash^M: bad interpreter: No such file or directory
```

or scripts fail with `$'\r': command not found`.

**Cause**

The script files were checked out with Windows (CRLF) line endings, usually because `core.autocrlf` is enabled on Windows or the files were edited in an editor that saved CRLF. Bash requires LF.

**Solution**

Normalize the files:

```bash
# Convert a single file
sed -i 's/\r$//' scripts/deploy.sh

# Or, with dos2unix
dos2unix scripts/*.sh
```

Prevent it from happening again by adding a `.gitattributes` rule:

```
*.sh text eol=lf
```

and re-checking out the files (`git add --renormalize .`).

---

## 9. Slow builds on `/mnt/c` (WSL)

**Symptom**

`cargo build` or `docker compose build` takes many minutes, with high disk I/O, when the repository lives under `/mnt/c/...` in WSL.

**Cause**

The Windows filesystem is accessed through a translation layer from WSL, which makes the many small file operations Cargo performs dramatically slower than on the native Linux filesystem.

**Solution**

Move the repository into the WSL filesystem, for example:

```bash
mv /mnt/c/Users/you/projects/repo ~/projects/repo
cd ~/projects/repo
```

Then rebuild. Build times typically drop by an order of magnitude. Keep editor and terminal working from the same WSL path to avoid mixing the two filesystems.

---

## 10. Homebrew Rust shadowing rustup

**Symptom**

```
error: no such command: `target`
```

or `rustup` commands fail with `error: rustup is not installed at ...`, or `rustc --version` reports a different version than `rustup show` does.

**Cause**

A Rust installation from Homebrew (`/opt/homebrew/bin/rustc`, `/usr/local/bin/rustc`) appears earlier on `PATH` than the rustup shims in `~/.cargo/bin`, so `cargo`/`rustc` resolve to the Homebrew copy, which is not managed by rustup and has no WASM target.

**Solution**

Check which binary is being used:

```bash
which -a rustc cargo rustup
```

Remove the Homebrew Rust:

```bash
brew uninstall rust
brew uninstall rustup   # if installed via Homebrew
```

Then reinstall via rustup if needed:

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

Ensure `~/.cargo/bin` comes before `/opt/homebrew/bin` in your shell profile, then open a new shell and confirm:

```bash
rustup show
```

---

## Bonus: missing build dependencies

**Symptom**

```
error: linker `cc` not found
```

or

```
error: failed to run custom build command for `openssl-sys`
  ... could not find system library 'openssl'
```

**Cause**

The C toolchain or a native library required by a dependency is not installed on your system.

**Solution**

Install the build essentials for your platform:

```bash
# Debian / Ubuntu
sudo apt-get update && sudo apt-get install -y build-essential pkg-config libssl-dev

# Fedora
sudo dnf install -y gcc pkgconf-pkg-config openssl-devel

# macOS
xcode-select --install
brew install pkg-config openssl
```

Then re-run the build.

---

## Still stuck?

- Search [GitHub Discussions](https://github.com/org/repo/discussions) — most of the entries above originated from questions asked there.
- Check [docs/GETTING_STARTED.md](./GETTING_STARTED.md) for setup prerequisites.
- Check [docs/faq.md](./faq.md) for product-level questions.
- If your problem isn't covered, open a new discussion with the exact error output, your OS, and the output of `rustc --version`, `stellar --version`, and `docker --version`.