# Authenticator recovery after migration

## Before migrating or backing up

Create a **password-protected settings export** with Account and access selected, in addition to the ordinary system backup. Store both separately and securely, and keep the export password. The full archive is not a protected key-recovery format. Do not place the server session secret or a raw two-factor encryption key in an unencrypted archive. Preserve the exact time using NTP; a different display time zone is fine.

When importing settings, a same-named account already on the destination is intentionally not overwritten, including its authenticator.

## Recover the original authenticator after migration

If you're locked out on a native server after importing settings or restoring a full archive, use the original **password-protected account settings export** (created with two-factor enabled) and the existing authenticator app. This works even if the two servers use different encryption keys or the destination already had the same username.

On the destination, stop the Homeio application (leave PostgreSQL running) to prevent concurrent sign-ins and account changes. Run from the native Homeio installation directory:

```bash
sudo bash scripts/restore-authenticator.sh /path/to/your-settings.homeio your-username
```

The command prompts privately for the export password and a fresh original authenticator code. It reads the original seed only from the protected export, validates possession with the current code, and re-encrypts it on the destination. It retains the destination account ID and password; it revokes all that account's sessions and generates replacement single-use recovery codes (old codes are invalid). Save the printed codes privately. Restart Homeio, then sign in with the destination password and your original authenticator app. Use `timedatectl status` on Linux to check clock sync if the code fails.

This is an explicit **local administrator recovery path**, not an automatic restore or an unauthenticated web endpoint. A raw full backup alone taken on a server using a different encryption key cannot recover the seed. If the source still works, create a fresh encrypted settings export there before migration. Older exports without portable TOTP material need the original server. No secret is printed except the newly generated backup codes. Live recovery requires access to the native installation and its database.
