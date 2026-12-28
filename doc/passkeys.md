# Passkeys

Passkeys are an optional alternative to the six-digit authenticator step **after the password**. This version deliberately does not offer passwordless login or replace the authenticator enrolment requirement. No paid service, environment-file change, or server restart is needed.

## Set up a passkey

1. Open Homeio at the stable, trusted HTTPS DNS address you use to reach it (for example `https://homeio.example.test`). Enable authenticator two-factor if it is not already enabled, and keep its recovery codes.
2. In **Settings → Account and access → Passkeys**, check **This address**. Select **Add**, give the device a name, enter your password and a fresh authenticator code, and confirm that the displayed address is the one you trust.
3. Complete the device PIN, biometric or security-key prompt. The browser and server verify the exact HTTPS origin and relying-party hostname. Homeio does not choose a relying party from proxy/forwarded host headers.
4. On the next sign-in from that address, after entering your password, select **Use a passkey**. The authenticator and one-time backup-code alternatives remain available. Remove a registered key in Settings using the password and a fresh authenticator code; sign out affected devices separately.

Passkeys are scoped to the exact HTTPS origin, including a non-default port. A changed domain needs a fresh registration, but users can remove an old key from another trusted HTTPS address after authenticating. Plain HTTP and IP-address URLs do not support this feature. Up to ten credentials per account are supported. Turning off or resetting two-factor clears that account's passkeys. Homeio stores only public credentials, IDs, counters and metadata, never private keys or biometrics.

Full backups and encrypted account settings exports include the registered public credentials as part of account data (not a separate backup). Restore the same HTTPS address and readable authenticator enrollment to retain the keys. The existing fallback that disables unreadable two-factor after a cross-server full restore also clears passkeys; re-enrol two-factor and register a fresh key afterward. Older snapshots may reintroduce credentials that were present when the snapshot was saved; remove any no-longer-trusted credential. The authenticator recovery PR is separate.

Unfinished WebAuthn ceremonies and the existing partial-auth retry/replay guards are process-local and expire; a Homeio restart drops pending ceremonies. The implementation targets Homeio's usual single-server deployment, not multi-worker/distributed authentication. Device passkey synchronization is handled by the user's authenticator/platform; Homeio never backs up private keys.
