# Fallen Studio: Telegram sign-in

[English](README.md) | [Русский](README.ru.md)

This repository holds the code that runs when you sign in to the Fallen Studio platform with Telegram. It is published so you can check what the platform receives about you.

## What happens

1. The platform makes a one-time code valid for 10 minutes and opens the studio bot with it (`platform/api/code.ts`, `platform/lib/telegram-bot.ts`).
2. You press Start. The bot shows your Telegram ID and username and asks whether to share them. Nothing is sent to the platform until you press "Share and sign in" (`bot/PortalAuth.ts`, `registerPortalAuth`).
3. After you press it, the bot sends the platform one request with the code, your Telegram ID and your username, or your profile name if you have no username (`confirmPortalCode`). Invites that require the studio chat first ask the platform whether the check is needed (`platform/api/policy.ts`), and the bot checks membership with the Telegram Bot API.
4. The browser that asked for the code sees the confirmation and signs you in (`platform/api/poll.ts`). It shows what the bot passed.

The whole request from the bot to the platform:

```json
{
  "code": "k3Jd9...",
  "telegramId": 123456789,
  "username": "nickname",
  "avatarUrl": null
}
```

## What the platform never gets

Your phone number, your password or two-step password, login codes Telegram sends you, your chats and contacts. The platform does not sign in to your account and cannot write on your behalf: after a sign-in, Telegram -> Settings -> Devices shows no new session.

## Files

| File | Side | Role |
| --- | --- | --- |
| `bot/PortalAuth.ts` | Bot | `/start` handler, consent buttons, the request to the platform |
| `platform/api/code.ts` | Platform | Issues the one-time code |
| `platform/api/policy.ts` | Platform | Says whether an invite needs studio chat membership |
| `platform/api/confirm.ts` | Platform | Takes the bot's request |
| `platform/api/poll.ts` | Platform | Signs in the browser that asked for the code |
| `platform/lib/telegram-bot.ts` | Platform | Code storage and checks |

These are copies of the files from the private bot and platform repositories, without their surrounding modules.
