import TelegramBot from 'node-telegram-bot-api';
import {getPortalAuth, getPortalMembershipChatId} from './Config';
import {Localization} from './Localization';
import {describeError} from './ErrorFormatting';
import {escapeHtml} from './Bot';

export const DEEP_LINK_PREFIX = 'auth_';

const CODE_PATTERN = /^[A-Za-z0-9_-]{6,64}$/u;

export type PortalAuthOutcome = 'confirmed' | 'expired' | 'unavailable' | 'invalid' | 'not_member' | AccountRefusal;

/** Why the platform will not sign the confirmed account in. */
type AccountRefusal = 'unknown' | 'inactive' | 'frozen';

const REFUSALS: readonly string[] = ['unknown', 'inactive', 'frozen'] satisfies AccountRefusal[];

const OUTCOME_MESSAGES: Partial<Record<PortalAuthOutcome, string>> = {
    confirmed: 'messages.authConfirmed',
    expired: 'messages.authExpired',
    unknown: 'messages.authUnknownAccount',
    inactive: 'messages.authInactive',
    frozen: 'messages.authFrozen',
};

export function isPortalAuthEnabled(): boolean {
    return getPortalAuth() !== null;
}

const REQUEST_TIMEOUT_MS = 8000;
const PREFERRED_URL_TTL_MS = 5 * 60 * 1000;

let preferredUrl: string | null = null;
let preferredUntil = 0;

function orderedUrls(urls: string[]): string[] {
    if (!preferredUrl || Date.now() > preferredUntil || !urls.includes(preferredUrl)) {
        return urls;
    }
    return [preferredUrl, ...urls.filter(url => url !== preferredUrl)];
}

async function portalFetch(path: string, body: unknown): Promise<Response | null> {
    const portal = getPortalAuth();
    if (!portal) return null;

    for (const url of orderedUrls(portal.urls)) {
        let response: Response;
        try {
            response = await fetch(`${url}${path}`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    authorization: `Bearer ${portal.secret}`,
                },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
        } catch (error) {
            console.error(`[portal-auth] ${url} unreachable: ${describeError(error)}`);
            continue;
        }
        if (response.status >= 500) {
            console.error(`[portal-auth] ${url} answered ${response.status}`);
            continue;
        }
        preferredUrl = url;
        preferredUntil = Date.now() + PREFERRED_URL_TTL_MS;
        return response;
    }
    return null;
}

export function extractCode(raw: string | undefined): string | null {
    if (!raw) return null;
    const value = raw.startsWith(DEEP_LINK_PREFIX) ? raw.slice(DEEP_LINK_PREFIX.length) : raw;
    return CODE_PATTERN.test(value) ? value : null;
}

function profileName(from: TelegramBot.User): string {
    return [from.first_name, from.last_name].filter(Boolean).join(' ');
}

/** The username value sent to the platform: the @username, else the profile name. */
function portalUsername(from: TelegramBot.User): string | null {
    return from.username ?? (profileName(from) || null);
}

function sharedLabel(from: TelegramBot.User): string {
    return from.username ? `@${from.username}` : profileName(from) || '-';
}

export async function confirmPortalCode(
    code: string,
    from: TelegramBot.User,
): Promise<PortalAuthOutcome> {
    const response = await portalFetch('/api/auth/telegram/confirm', {
        code,
        telegramId: from.id,
        username: portalUsername(from),
        avatarUrl: null,
    });
    if (!response) return 'unavailable';

    if (response.ok) {
        const result = await response.json().catch(() => null) as {refusal?: unknown} | null;
        const refusal = result?.refusal;
        return typeof refusal === 'string' && REFUSALS.includes(refusal) ? refusal as AccountRefusal : 'confirmed';
    }
    if (response.status === 404) return 'expired';
    if (response.status === 400) return 'invalid';

    console.error(`[portal-auth] Portal answered ${response.status}`);
    return 'unavailable';
}

async function requiresMembership(code: string, telegramId: number): Promise<boolean> {
    const response = await portalFetch('/api/auth/telegram/policy', {code, telegramId});
    if (!response?.ok) return true;
    try {
        const result = await response.json() as {requiresChatMembership?: unknown};
        return result.requiresChatMembership !== false;
    } catch (error) {
        console.error(`[portal-auth] Policy response unreadable: ${describeError(error)}`);
        return true;
    }
}

/** Membership check, then confirmation; returns the localization key of the reply and whether the code was confirmed. */
async function signIn(bot: TelegramBot, code: string, from: TelegramBot.User): Promise<{key: string, confirmed: boolean}> {
    if (await requiresMembership(code, from.id)) {
        try {
            const member = await bot.getChatMember(getPortalMembershipChatId(), from.id);
            if (member.status === 'left' || member.status === 'kicked') {
                return {key: 'messages.authMembershipRequired', confirmed: false};
            }
        } catch (error) {
            console.error(`[portal-auth] Membership check failed: ${describeError(error)}`);
            return {key: 'messages.authUnavailable', confirmed: false};
        }
    }

    const outcome = await confirmPortalCode(code, from);
    return {key: OUTCOME_MESSAGES[outcome] ?? 'messages.authUnavailable', confirmed: outcome === 'confirmed'};
}

export function registerPortalAuth(bot: TelegramBot, localization: Localization): void {
    if (!isPortalAuthEnabled()) return;

    const handle = async (msg: TelegramBot.Message, raw: string | undefined): Promise<void> => {
        if (!msg.from) return;

        if (msg.chat.type !== 'private') {
            await bot.sendMessage(msg.chat.id, localization.text('messages.authPrivateOnly'), {
                parse_mode: 'HTML',
            });
            return;
        }

        const code = extractCode(raw);
        if (!code) {
            await bot.sendMessage(msg.chat.id, localization.text('messages.authUsage'), {
                parse_mode: 'HTML',
            });
            return;
        }

        const {key, confirmed} = await signIn(bot, code, msg.from);
        let text = localization.text(key);
        if (confirmed) {
            text += '\n\n' + localization.text('messages.authShared', {
                id: String(msg.from.id),
                username: escapeHtml(sharedLabel(msg.from)),
            });
        }
        await bot.sendMessage(msg.chat.id, text, {parse_mode: 'HTML'});
    };

    bot.onText(/^\/start(?:@\w+)?\s+(\S+)/u, (msg, match) => {
        void handle(msg, match?.[1]).catch(error => {
            console.error(`[portal-auth] /start failed: ${describeError(error)}`);
        });
    });

    bot.onText(/^\/auth(?:@\w+)?(?:\s+(\S+))?/u, (msg, match) => {
        void handle(msg, match?.[1]).catch(error => {
            console.error(`[portal-auth] /auth failed: ${describeError(error)}`);
        });
    });
}
