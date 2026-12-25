import { BOOTSTRAP_PORT } from "./bootstrap.ts";

/** Separate table: never flush sshguard's rules or another firewall's tables. */
export const firewallRules = `destroy table inet pi_roam
table inet pi_roam {
  set bootstrap_ports {
    type inet_service
    flags timeout
  }
  chain input {
    type filter hook input priority filter; policy drop;
    iifname "lo" accept
    ct state invalid drop
    tcp dport @bootstrap_ports accept
    tcp dport ${BOOTSTRAP_PORT} drop
    ct state established,related accept
    meta l4proto { icmp, ipv6-icmp } accept
    udp sport 67 udp dport 68 accept
    tcp dport 22 accept
  }
}
`;

export const firewallUnit = `[Unit]
Description=Pi Roam VM ingress firewall
After=nftables.service
Before=network-pre.target ssh.service ssh.socket sshguard.service
Wants=network-pre.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/pi-roam/firewall.nft

[Install]
WantedBy=multi-user.target
`;
