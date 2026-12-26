# Hetzner Cloud VMs

Provision [Hetzner Cloud VMs](https://www.hetzner.com/cloud/) directly from Pi Roam and use them for sessions, Files, and terminals.

## Set up

- **Pi host:** Pi Roam 1.11 on Linux or macOS, with Git and the OpenSSH client tools `ssh`, `ssh-keygen`, `ssh-keyscan`, `ssh-agent`, and `ssh-add`. Pi Roam and its session worker must share the local filesystem and SSH agent socket.
- **Hetzner:** A Cloud project, preferably dedicated to Pi Roam.

Install on the machine running Pi Roam:

```sh
pi-roam plugin install git:github.com/narkaTee/pi-roam-hcloud
```

In the Hetzner Cloud Console, create an API token with **Read & Write** permissions for the project. As the Pi owner, save it under **Global Settings → Hetzner Cloud connection**. Pi Roam validates access and stores the token in its vault without creating a server. To rotate it, save a replacement token from the same project before revoking the old one.

## Use a VM

1. As the Pi owner, open your workspace's **Settings → New → Hetzner Cloud VM**. Choose an operating system, architecture, location, and server type. Prices include tax and the required public IPv4 address, but not traffic overages.
2. Review the quote and click **Make** to create the Pi entry and start provisioning a billable server. Pi Roam verifies the SSH host key automatically. If that fails, copy the `SHA256:…` ED25519 fingerprint from the Hetzner console and use **Verify and connect** in VM Settings. Do not use a fingerprint from an SSH prompt.
3. Once the VM is **Ready**, select it and `/home/piworker` when starting or moving a session. Clone your repository on the VM if needed.
4. When finished, use **Destroy VM**. This permanently deletes the server and its disk. Pi Roam keeps the entry until Hetzner confirms deletion, so you can retry if needed.

**Billing and cleanup:** Hetzner bills until the server is deleted. Powering it off, stopping Pi Roam, or uninstalling the plugin does not clean it up. Generic **Delete** removes the Pi entry and only attempts cloud cleanup once, so prefer **Destroy VM**. If provisioning times out, keep the Pi entry and check the server name shown in Settings against the Hetzner console before retrying. If Pi Roam loses access, check for and delete leftover servers in the Hetzner console.

### Supported operating systems

Choose **Debian 13** (the default) or **Ubuntu 24.04 LTS**. The plugin reads Hetzner's live system image catalog (`GET /v1/images`) and only offers plans that match the selected image and CPU architecture. It checks availability again before creating a server.

Other Hetzner images are not offered because the plugin's first boot setup configures OS-specific packages and services for SSH, the firewall, and `sshguard`. Existing VM entries without a saved image are treated as Debian 13.

## Security

New VMs allow only key-based SSH on public TCP 22. The guest firewall blocks other unsolicited inbound traffic, apart from the temporary verification service and essential network traffic. `sshguard` blocks sources that repeatedly fail to authenticate. Only grant VM access to workspaces you trust with a shell.

These VMs are intended for short-lived work. The plugin does not configure automatic security updates. Destroy VMs when you no longer need them. If you keep one running, take responsibility for patching and securing it.

### Automatic SSH verification

Pi Roam verifies the VM's identity before logging in. It does not trust the first SSH host key it sees.

1. **Set up a temporary verifier.** Pi Roam generates a random secret for this VM, stores it in its vault, and passes it to the VM in its cloud-init data. Once the guest firewall and `sshguard` are running, the VM opens TCP 48229 for a sandboxed verification service. Pi Roam makes the outbound connection, so no inbound port is needed on the Pi host.
2. **Verify and pin the host key.** Pi Roam sends a fresh random challenge. The VM replies with its public ED25519 host key and an HMAC-SHA256 proof made with the bootstrap secret. The proof covers the challenge, the Hetzner server ID, and the host key. Pi Roam checks all three before pinning the key. An old reply or a substituted key won't pass, and the secret itself never crosses the public verification connection.
3. **Close the verifier.** Pi Roam tests SSH against the pinned key, then sends an authenticated shutdown request over that SSH connection. It checks that the service has stopped and the socket is closed before marking the VM **Ready**. Both the listener and the temporary firewall rule have an eight-minute fallback limit. The listener does not run on subsequent boots.

This process trusts Hetzner and the VM's initial setup to protect the cloud-init data. If the proof fails, Pi Roam does not trust the key. Use the fingerprint from the Hetzner console for manual verification.

## Develop

```sh
npm ci
npm run check
npm test
```

`npm test` runs both suites. Use `npm run test:server` or `npm run test:page` to run one suite. Automated tests do not call the live Hetzner API.
