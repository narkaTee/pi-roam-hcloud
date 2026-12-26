# Hetzner Cloud VMs

Milestone 1: provision a disposable Debian 13 server and use it as a normal Pi Roam machine. Project sync, automatic expiration, and automatic shutdown are not included.

## Set up

- Use Pi Roam 1.11 and a Linux or macOS Pi host with OpenSSH (`ssh`, `ssh-keygen`, `ssh-keyscan`, `ssh-agent`, `ssh-add`). Pi and the session worker must share the local filesystem and SSH agent socket, as with Pi Roam's built-in managed SSH connections.
- Install this folder on the Pi's Plugins page, or run `pi-roam plugin install /absolute/path/to/pi-roam-hcloud` on the Pi server.
- Create a **read/write API token** in a dedicated Hetzner Cloud project. As the Pi owner, go to **Global Settings → Hetzner Cloud connection**, paste the token and click **Save token**. Pi tests API access without provisioning anything, then saves the token in its vault. No token file or restart is needed. Don't put the token in the repository, chat, or a guest.
- To rotate, save the replacement token before revoking the old one. When there are managed VMs, Pi checks that the replacement can find those servers by name and ownership label. A pending create whose outcome is unknown can block rotation; resolve it first. After rotation, existing VMs using the Global connection use the new token for cleanup. VM entries created by the original file-based version keep their original per-VM vault credential until destroyed.

## Provision a machine

1. As Pi owner, go to the project's **Settings → New → Hetzner Cloud VM**. To provision an Arm VM, choose **Architecture → Arm64 (AArch64)**. For an Intel/AMD VM, choose **x86-64 (AMD64)**, or leave **All architectures** selected. Choose a location and an available Debian 13-compatible server type (such as a CAX plan for Arm) from your project’s live Hetzner catalog. The location picker marks locations without an available plan for the selected architecture. The picker shows vCPUs, RAM, disk, and hourly and monthly prices. Quotes use the project’s currency and include tax and the required public IPv4 address, but not traffic overages. Making the Pi entry doesn't create a server or start billing.
2. Open the machine's Settings, review the current quote, and click **Provision VM**. Pi checks the plan is still listed as available before requesting a new server. The server has a public IPv4 address. Cloud-init sets up a persistent default-deny nftables firewall in the guest. Public SSH on TCP 22 is allowed from any IP; established connections, loopback and network-control traffic (ICMP and DHCP replies) are allowed. The plugin does not create a Hetzner Cloud Firewall. This guest policy starts during cloud-init and persists across reboot. SSH uses a generated per-VM key. Cloud-init turns off password, keyboard-interactive, and root SSH login, installs and starts `sshguard`, and enables the non-root `piworker` account without sudo.
3. For new VM entries, Pi starts verifying the SSH host key automatically after provisioning. The new VM briefly listens on public TCP **48229** after cloud-init and `sshguard` are ready. Pi initiates the connection, checks a proof bound to a fresh challenge, the Hetzner server ID, and the public host key, and pins the key before authenticating over SSH. Nothing needs inbound access to Pi. The guest firewall opens that port only while the listener runs. After verifying the host key and testing SSH, Pi tells the listener to stop over the verified SSH connection and checks that the service and socket are closed before marking the VM ready. The firewall removes the verification rule at service exit; the listener and rule both have an **eight-minute** fallback limit. The listener is not enabled for future boots. If Pi can't reach the endpoint, you can retry from VM Settings while it is still running.
   **Fallback:** Open the server's Hetzner console and copy the `SHA256:…` fingerprint printed next to `Pi Roam: verify this ED25519 SSH host fingerprint in Settings`. In VM Settings click **Verify and connect**. VMs created before authenticated pull still use this flow. The guest firewall and immediate shutdown apply only to newly provisioned VMs; existing running VMs are not changed. Never copy a fingerprint from an unauthenticated SSH prompt.
4. Choose the machine and `/home/piworker` when starting or moving a session. Clone a repository manually for now. Tools, Files and terminals should all use the remote machine.
5. When done, use **Destroy VM**. Pi Roam removes the entry once Hetzner confirms the server is gone. If deletion cannot be confirmed, the entry stays with the error and **Retry deletion**. This deletes the disk. If the known server is already gone in Hetzner, **Destroy VM** simply removes its Pi entry. Generic **Delete** removes the Pi entry first and makes at most one best-effort cloud cleanup attempt; failures are logged and not retried. The server can still incur charges if that attempt fails, so prefer **Destroy VM**. Shutting down Pi, disabling/uninstalling the plugin, or shutting down the VM is **not** cleanup. Hetzner bills for servers until they are deleted.

If a create times out, keep the Pi entry. The cloud server name is shown in Settings. Check it in Hetzner; retrying Provision looks for that name and its ownership label before creating anything. Destroy refuses unrelated servers and retains its record if it can't determine the outcome. If a token is revoked or Pi loses its state, use the Hetzner console to verify and remove the server. This milestone does not have a quota manager or automatic expiry.

The bootstrap secret is unique to the VM; Pi stores it in its vault and sends it only in the VM’s provisioning user data, not on the public endpoint. The guest removes the temporary credential file after starting the sandboxed service. As with any cloud-init data, the cloud provider and code with access to the VM’s user data or instance metadata must be trusted during bootstrap. Pi stops using the secret once it pins the host key.

Use a workspace that you trust to have shell access to the VM. The API token isn't sent to the VM or exposed by the plugin's worker target; users/agents with unrestricted shell access to **This device** already have the Pi service user's local access. Avoid changing the VM's host keys or replacing it outside Pi; recreate a disposable VM rather than overriding a changed key.

## Develop

```sh
npm ci
npm run check
npm test
```

`npm test` runs server and page tests. Use `npm run test:server` or `npm run test:page` to run just one suite. The readiness integration test uses a stand-in guest with the real Pi server and OpenSSH agent. Use the live smoke test to verify SSH commands and worker access on a real VM.

Live smoke test: use a dedicated test project in Hetzner, provision one VM as above, wait for automatic verification, open Files and a terminal, and run `whoami` and `uname -m` in both a terminal and a session tool. Repeat on a CAX plan and check that `uname -m` reports `aarch64`. Confirm that TCP 48229 stops answering as soon as Pi marks the VM ready. Check that SSH still works and that other unsolicited inbound ports are blocked. Destroy the VM and confirm the server and public IP are gone. Automated tests don't use the live API.
