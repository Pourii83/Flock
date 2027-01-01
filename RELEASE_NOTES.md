Secret chats on all your devices, scheduled messages, your own GIFs, Watch together, and Android calls that ring like a phone.

> **Upgrading:** run the installer again once (config and database are kept); it also brings the new `flockctl` menu. Phones need this APK and the Windows app needs this installer. The web app updates by itself once the server runs this version.
>
> - **Secret chats:** both people need this version to start a new one. The ones you have stay readable.
> - **Updating from the admin page** is now off until the server's owner turns it on: `SELF_UPDATE_ENABLED=1` in `/etc/flock/flock.env`.
> - **Docker and manual installs:** the server no longer starts with a missing, short or example `JWT_SECRET`, or an example database password.

### 🔒 Secret chats
- They work on **all devices** of both people, and the keys change with every message, so a stolen key doesn't open older ones.
- When someone signs in on a **new device**, the chat waits until you confirm it, with ten emojis to compare.
- Opened files no longer stay on the phone after the message is deleted or you sign out.

### 💬 Chat
- **Scheduled messages:** hold Send, pick a day and a time. The server sends them, also with your devices off.
- **Your own GIFs** in the emoji panel, from a file or from one someone sent you. MP4 GIFs play without sound.
- Large emojis and reactions **move**, and come from your own server.
- Link previews, unread mentions, chat folders you can order or turn off, and drafts that follow you to every device.
- Photos shrink before they are sent. The viewer swipes through the chat's photos and videos, and zooms both.

### 📞 Calls
- **Watch together:** share a YouTube, Aparat, video or audio link that plays in step for everyone.
- On Android a call **rings like a phone call**, with Accept and Decline over the lock screen.
- Raise your hand, set your microphone level before joining, and keep the sound on your headset on phones.

### 🛡️ Security and admin
- **Settings → Devices** shows where your account is signed in and signs out any of them.
- Passwords need at least 8 characters. Sign-in, sign-up and uploads have limits.
- Admins set GIF storage, the shortest password and the most people in a call.

### 🖥️ Server
- **`flockctl`**: a menu for updates, logs, **backup and restore**, mirrors and certificates. It now keeps itself up to date.
- Installs where the internet is limited: packages from mirrors inside Iran, and a certificate you already have.
- Faster lists and search, and lighter start-up.
