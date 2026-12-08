# MediFinder India — WhatsApp VPS Services

This folder contains isolated Docker Compose services for the two requested gateway choices:

- OpenWA: WhatsApp Web automation API.
- Evolution API: alternate WhatsApp gateway that can connect to chatbot/workflow services.

## Important: one WhatsApp number

Do **not** pair the same WhatsApp number to OpenWA and Evolution at the same time. They are separate WhatsApp Web sessions and do not share a login/session store. Run only one gateway profile at a time. To change gateway, stop the current profile, disconnect/log out that linked device from WhatsApp, then start and pair the other gateway.

OpenWA and the default Evolution WhatsApp Web/Baileys connection are unofficial integrations, not Meta's official WhatsApp Business Platform. They can stop working or lead to account restrictions. For a production business number, evaluate Meta's official Cloud API before sending customer notifications at scale. Only message customers who have opted in and respect WhatsApp policies.

## VPS baseline

Recommended starting point for one active gateway at a time:

- Ubuntu 24.04 LTS, 64-bit
- 2 vCPU, 4 GB RAM, 40 GB SSD
- A domain or subdomain for HTTPS
- SSH access and firewall control

Install Docker Engine and the Compose plugin using Docker's official Ubuntu instructions:
https://docs.docker.com/engine/install/ubuntu/

## Configure secrets

On the VPS, clone the MediFinder repository and enter this folder:

```bash
git clone --branch feature/whatsapp-automation https://github.com/medifinderindia/Medifinderindia.git
cd Medifinderindia/whatsapp
cp .env.example .env
nano .env
```

Replace every example secret with a unique random value. You can generate values with:

```bash
openssl rand -hex 32
```

Never paste real API keys, database passwords, QR codes, or session files into GitHub, chat messages, screenshots, or frontend JavaScript.

## Start OpenWA (automation gateway)

```bash
docker compose --profile openwa up -d openwa
docker compose logs -f openwa
```

The service is bound to 127.0.0.1:8081 on the VPS, not exposed directly to the public internet. Pair the WhatsApp account only after an authenticated, private access method has been configured. Keep the named Docker volume `openwa_sessions` so the login profile survives container recreation.

## Start Evolution API (alternative gateway)

First stop OpenWA:

```bash
docker compose --profile openwa down
```

Then start Evolution and its private database/cache:

```bash
docker compose --profile evolution up -d
docker compose --profile evolution ps
docker compose logs -f evolution
```

Evolution API is bound to 127.0.0.1:8082. PostgreSQL and Redis are private to the Docker network and have no public ports.

## Switch back to OpenWA

Stop Evolution before pairing the same number in OpenWA:

```bash
docker compose --profile evolution down
docker compose --profile openwa up -d openwa
```

Do not use `down -v`: that would delete persistent database and WhatsApp session volumes.

## HTTPS and access control

Put a maintained reverse proxy (Caddy or Nginx) in front of the loopback-bound API ports. Use separate HTTPS subdomains if both gateways need remote admin access. Require strong authentication/IP restrictions, and do not publicly expose QR-code routes, API docs, health endpoints, or gateway admin endpoints. Do not expose ports 8081/8082 directly in the VPS firewall.

## Current implementation boundary

This compose setup provisions the gateway infrastructure only. It does not yet connect WhatsApp events to MediFinder's customer/order tables, send order notifications, or enable an AI assistant. Those workflows must be added in a separate webhook/bot service with server-side authentication and strict data access controls.

Before sending any order or payment information, the bot must verify the customer's identity and fetch the latest state from MediFinder's backend. Never accept payment success, order status, price, or stock claims from a WhatsApp message alone.

## References

- OpenWA: https://github.com/open-wa/wa-automate-nodejs
- Evolution API: https://github.com/EvolutionAPI/evolution-api
- Evolution Docker guide: https://doc.evolution-api.com/v2/en/install/docker
- Docker Engine on Ubuntu: https://docs.docker.com/engine/install/ubuntu/
