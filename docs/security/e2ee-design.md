# Secret chats: design for a stronger end-to-end encryption (v2)

Status: built, and used for every new secret chat. What is left is the web's stronger key storage (section 3). Where the build differs from the first plan, the section says so.

## 1. Where we are now (v1)

- Each device makes one Curve25519 key pair with `nacl.box.keyPair` on first use. Only the public
  half is sent to the server (`POST /api/devices`, table `device_keys`). The secret half stays on
  the device: the OS keystore on Android, browser storage on the web.
- A secret chat is a direct conversation with `secret = true`, bound to one device of each user
  (`secret_initiator_device`, `secret_recipient_device`). The other user accepts it on one device.
  There is one secret chat per pair of devices.
- Messages are sealed with `nacl.box.before(peerPublicKey, mySecretKey)` (XSalsa20-Poly1305). The
  shared key is made once, cached in memory and kept for the life of the device. The envelope is
  `{"v":1,"n":nonce,"c":ciphertext}`.
- Files get a fresh random NaCl secretbox key, are encrypted as one box, and the key, name,
  type, size and caption travel inside the encrypted message text (`sealed`). The apps can also open
  files encrypted in 2 MB chunks, but don't send them yet: older Android apps can't open those.
  Limit: 50 MB.
- The first key seen for a peer in a chat is pinned on the device. A different key later (or the
  chat turning into a normal one) stops the chat (`changed`). Two users can compare 10 emojis
  derived from both public keys.
- Call events, reactions and read marks are plaintext metadata and work in secret chats too.

Limits of v1:

- **No forward secrecy.** One stolen device key opens every recorded message of that device's
  secret chats.
- **No recovery after a leak.** The same shared key stays in use; a leaked key also opens future
  messages.
- **One device per user per chat.** The user's other devices cannot read it, and history is not
  available on them.
- **Verification is manual and optional.** The 10 emojis hash only the two public keys, not the
  user or device ids. Until the users compare them, the server could substitute a key.
- **Metadata is visible.** The server sees who talks to whom, when, message sizes, call events and
  reactions; it can drop or delay messages.

## 2. Goals and non-goals

Goals:

- Per-device identity keys plus short-lived session keys, so a leaked long-term key does not open
  past messages (forward secrecy) and a leak does not open future messages forever (post-compromise
  security).
- A session that advances with every message (Double Ratchet) and recovers after a device is
  replaced or a key is rotated.
- A clear upgrade path: existing v1 chats stay readable; new secret chats use v2.
- Verification bound to users and devices, with a warning that cannot be missed on key change.

Non-goals for the first step: hiding metadata or IP addresses (use the TURN relay for IPs),
anonymity, protection of a compromised or unlocked device, multi-device history sync, and end-to-end
encryption for groups and channels (a later step with sender keys).

## 3. Keys

Every device has:

- **Identity key (Ed25519, long-term).** Signs the device's prekeys. Its public half identifies the
  device in the safety number. The key agreement in section 4 needs X25519 keys, so `IK` there is a
  second, X25519 identity key signed by this one. (Decided in step 1: NaCl has no conversion between
  the two kinds, and no key then does two jobs.)
- **Signed prekey (X25519).** Signed by the identity key, rotated about every 30 days. The old one
  is kept until no session is still starting with it.
- **One-time prekeys (X25519).** A batch (for example 100) uploaded at registration, each used by
  at most one session. The client uploads more when the server reports fewer than 20 left.

The server stores public keys only: identity key, signed prekey with its signature and expiry, and
the unused one-time prekeys. Signatures are checked on the client before a bundle is used.

The web app cannot use the OS keystore; its identity key is exposed to XSS like any script data.
Later PR: non-extractable WebCrypto keys or a passphrase-wrapped key (Argon2id). The CSP lowers XSS
risk but does not remove it, so secret chat users on the web should be told this.

## 4. Starting a session (X3DH-style)

The initiator fetches the recipient device's bundle from the server and makes an ephemeral X25519
key `EK_A`:

```
DH1 = DH(IK_A, SPK_B)      DH2 = DH(EK_A, IK_B)
DH3 = DH(EK_A, SPK_B)      DH4 = DH(EK_A, OPK_B)   (when a one-time prekey is available)
SK  = HKDF-SHA256(F || DH1 || DH2 || DH3 || DH4)
```

`F` is 32 bytes of `0xFF`, as in X3DH. The associated data for the whole session binds the protocol
version, conversation id, both user ids, both device ids and both identity public keys. A message
built for one pair of people/devices therefore cannot be replayed into another chat.

The server removes a used one-time prekey atomically (`DELETE ... RETURNING`). When none is left,
the signed prekey is used alone and the initiator starts the session with a new ephemeral key on
every message until a one-time prekey is available again. This case is visible in the session and
the client replenishes prekeys early.

## 5. Messages: Double Ratchet

- A **root key** starts from `SK`. Each direction of the conversation has its own **chain key**.
- Every message derives a fresh **message key** from the chain key; the chain key moves forward
  and the old one is dropped. The message key is deleted after the message is opened once.
- Every reply carries a new DH ratchet public key; the root key and both chains are renewed, which
  gives post-compromise security.
- AEAD: XChaCha20-Poly1305 (or XSalsa20-Poly1305 through NaCl, as v1 does). The nonce is derived
  from the message key, never reused. NaCl's box takes no associated data, so the box's key and nonce
  come from HKDF over the message key and a hash of that data: change any of it and the box no longer
  opens. It holds the header and the session's own data: version,
  conversation id, sender and recipient device ids, ratchet public key, previous chain length,
  message number.
- **Out-of-order messages:** up to 1000 skipped message keys are kept per session for at most 30
  days, then dropped. A repeated message number is rejected, never opened twice.
- **Envelope:** `{"v":2,"h":{...},"c":...}` (the nonce isn't sent, both sides derive it). The first message of a session also carries the
  session setup header (identity key, signed prekey id, one-time prekey id, ephemeral key) until
  the initiator receives a reply. The server treats the body as an opaque text, as it does for v1,
  but allows a larger envelope (20,000 characters are enough for the longest text; files carry only the metadata).

## 6. Files

A fresh random secretbox key per file as in v1, chunked encryption (2 MB chunks, distinct
nonce per chunk), and the key plus metadata inside the encrypted message text. In v2 the file key
is wrapped in the ratchet message. The message id isn't known before the upload, so it can't be bound to
the file; the key is used for that file only, and the sealed metadata holds its size, which fixes the number
of chunks. A device also remembers which message a text came with, so the server can't show it as another.
On phones an opened file lies unsealed in the app's private cache, for players and other apps to read. It is
deleted with its message, on signing out and at every start of the app.
The 50 MB cap stays. Encryption in a Web Worker can come later if the UI still freezes on large
files.

## 7. Multiple devices

- Each device registers its own bundle and has one session per chat with each other device of both people,
  the sender's own included. There is one v2 chat per two people, on all their devices; nobody has to accept it.
- **Envelope of a v2 message:** `{"v":2,"c":...,"k":[...]}`. The text is sealed once with a fresh random key
  (`c`); `k` holds one ratchet message (section 5) per device with that key and the SHA-256 of `c`. Without
  the hash, one receiving device (it has the key too) could hand the others another text in the sender's name.
  So the message stays one text for the server, and everything that works on messages goes on working.
- The server takes a message only when `k` names exactly the devices both people are signed in on. Otherwise
  it answers 409 and the sender looks at the devices again: no device is left out, no signed-out one reads on.
- **A device is in use while its session is signed in.** Signing it out (there, from the Devices list, or with
  a new password) takes it out of every secret chat; signing in again on it brings it back with the same identity.
  The Devices list says which devices read secret chats.
- A message opens once, so a device keeps the opened texts itself, the sender's own words too: in IndexedDB in
  browsers and the desktop app, in files sealed with a key from the keystore on phones. Deleting a message or
  the chat deletes them there. A new device can't read what was sent before it joined.
- When both sides write first at the same time, two sessions exist for a while; each side writes in the one
  used last, as Signal does.
- Groups and channels are not part of this step. They need sender keys (one chain per sender per
  group, distributed pairwise), which is a separate design.

## 8. Verification and key changes

- **Safety number:** SHA-256 over the protocol version and the sorted tuples
  `(user id, device id, identity key)` of all devices of both sides, shown as ten emojis (emojis only, as
  the users asked). It is bound to the accounts and devices, not only to two keys.
- **New device or key change:** the devices first seen are taken as theirs. A device that shows up later, or a
  known one with another identity, on either side, stops the chat: nothing is sent, and nothing of that device
  is opened, until the user confirms it, with the emojis to compare first. Confirmed identities are stored on
  the device only, per person, so one answer holds for all chats with them.
- Existing v1 pins stay valid for v1 chats. A future key transparency log is out of scope.

## 9. Server and storage

- New or extended endpoints (all authenticated, rate-limited):
  - register the device bundle (identity key, signed prekey, one-time prekeys);
  - fetch a user's device bundle for a session (plaintext public keys only);
  - count and upload one-time prekeys;
  - delete a device and its prekeys.
- Only the owner can add or remove their own device keys. Validation is limited to format, lengths
  and counts; the server never verifies or interprets ciphertexts.
- Tables: keep `device_keys` for the identity key and device id; add `device_prekeys` for signed and
  one-time prekeys with their signatures and expiry. A v2 message body limit is checked on shape
  (`v: 2`) like v1 does.
- **Step 2 as built** (`server/src/routes.js`, `server/test/devices.test.js`): `PUT /devices/:id/bundle` sets
  the identity once and rotates the signed prekey (only the newest is kept); `GET` and `POST
  /devices/:id/prekeys` count and add one-time prekeys; `GET /users/:id/devices` lists someone's devices and
  identities; `POST /devices/:id/bundle` hands out a bundle and uses up one one-time prekey; `DELETE
  /devices/:id` takes a device out of v2 (its v1 key stays while a secret chat is bound to it). At most 20 v2
  devices per person and 200 waiting one-time prekeys per device. Handing out bundles has its own limits and
  stops when either person blocked the other.
- **Steps 3 to 5 as built:** `PUT /devices/:id/session` at every start ties a device to its signed-in session
  and answers how its keys are; the socket event `secret:devices` tells both sides of a v2 chat that someone's
  devices changed; `POST /conversations/secret` with `version: 2` makes (or finds) the v2 chat of two people.
  `conversations.secret_version` keeps the two kinds apart, and each takes its own envelopes only.
- The server still cannot read secret chats, but it can drop, delay or reorder envelopes, and it
  sees the metadata listed in section 1. This must be stated in the UI and docs.

## 10. Rollout

1. **Crypto module and tests** (client, no UI): identity keys, prekey signing, X3DH, Double Ratchet,
   envelope encoding. Tests: fixed known-answer vectors, out-of-order delivery, replay rejection,
   tampered header/ciphertext, skipped-key limit, session restore after reload.
2. **Server:** new tables and endpoints, migration, format checks; v1 endpoints keep working.
3. **Client sessions and envelope v2** behind a capability flag: a device advertises `v2` on
   registration; a new secret chat starts on v2 only when both devices do. Session state per
   conversation and peer device is saved on the device.
4. **Files v2, multi-device fan-out and device management UI**, safety number screen and the
   mandatory key-change warning.
5. **Default on.** v1 chats stay readable and no new one can be started (decided not to wait a release):
   the other person has to have opened an app that knows v2 once. An older app is told to update when it starts a
   secret chat, and shows a v2 chat as being on another device.

Steps 1 to 5 are done.

Each step keeps v1 chats readable and can be reverted on its own.

## 11. Limits to state in the UI and docs

- Flock cannot read secret chats, but it sees who talks to whom, when, message sizes, call events,
  reactions and IP addresses, and it can delay or drop messages. It could also hand a user a
  substituted key until they verify the safety number.
- A stolen or unlocked device exposes that device's messages and, until the next ratchet step, the
  messages arriving after it; screenshots and saved files can always be copied by the recipient.
- The web app keeps keys in browser storage, which is exposed to XSS; the installed apps give
  stronger protection.
