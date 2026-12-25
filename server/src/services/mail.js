/**
 * Plain-text email through an SMTP mailbox (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS).
 * Port 465 uses TLS from the start; 587 or 25 upgrade with STARTTLS. No extra packages.
 * Without settings it answers { status: 'not_configured' } and sends nothing.
 */
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { config } from '../config.js';

export const mailConfigured = () => Boolean(config.SMTP_HOST && config.SMTP_USER && config.SMTP_PASS);

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
/** Header text with non-ASCII characters encoded (RFC 2047). */
const header = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const addr = (s) => (String(s).match(/<([^>]+)>/) || [null, String(s).trim()])[1];

/** Reads SMTP replies; resolves with the whole reply (multi-line) when its last line arrives. */
function reader(socket) {
  let buf = '';
  let waiting = null;
  const tryResolve = () => {
    if (!waiting) return;
    const lines = buf.split('\r\n');
    for (let i = 0; i < lines.length - 1; i++) {
      if (/^\d{3} /.test(lines[i])) {
        const reply = lines.slice(0, i + 1).join('\n');
        buf = lines.slice(i + 1).join('\r\n');
        const w = waiting;
        waiting = null;
        w.resolve({ text: reply });
        return;
      }
    }
  };
  const onData = (d) => {
    buf += d.toString('utf8');
    tryResolve();
  };
  socket.on('data', onData);
  return {
    next: () =>
      new Promise((resolve, reject) => {
        waiting = { resolve, reject };
        tryResolve();
      }),
    detach: () => socket.off('data', onData),
  };
}

async function expect(rd, okCodes) {
  const r = await rd.next();
  const code = Number(r.text.split('\n').pop().slice(0, 3));
  if (!okCodes.includes(code)) throw new Error(`SMTP ${code}: ${r.text.split('\n').pop().slice(4, 160)}`);
  return r.text;
}

/** Dot-stuffing and CRLF line ends for the DATA section. */
const dataBlock = (s) => s.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');

/** Sends one email. Never throws: returns { status: 'sent' | 'failed' | 'not_configured', error }. */
export async function sendMail({ to, subject, text }) {
  if (!mailConfigured()) return { status: 'not_configured' };
  const port = config.SMTP_PORT;
  const from = config.MAIL_FROM || config.SMTP_USER;
  let socket;
  try {
    socket = await new Promise((resolve, reject) => {
      const s = port === 465 ? tls.connect({ host: config.SMTP_HOST, port, servername: config.SMTP_HOST }) : net.connect({ host: config.SMTP_HOST, port });
      s.setTimeout(15000, () => s.destroy(new Error('SMTP timed out')));
      s.once(port === 465 ? 'secureConnect' : 'connect', () => resolve(s));
      s.once('error', reject);
    });
    let rd = reader(socket);
    const say = (line) => socket.write(`${line}\r\n`);
    await expect(rd, [220]);
    say(`EHLO ${config.PLATFORM_DOMAIN || 'localhost'}`);
    const ehlo = await expect(rd, [250]);
    if (port !== 465) {
      if (!/STARTTLS/i.test(ehlo)) throw new Error('This mail server does not offer STARTTLS; use port 465');
      say('STARTTLS');
      await expect(rd, [220]);
      rd.detach();
      socket = await new Promise((resolve, reject) => {
        const s = tls.connect({ socket, servername: config.SMTP_HOST }, () => resolve(s));
        s.once('error', reject);
      });
      rd = reader(socket);
      say(`EHLO ${config.PLATFORM_DOMAIN || 'localhost'}`);
      await expect(rd, [250]);
    }
    say('AUTH LOGIN');
    await expect(rd, [334]);
    say(b64(config.SMTP_USER));
    await expect(rd, [334]);
    say(b64(config.SMTP_PASS));
    await expect(rd, [235]);
    say(`MAIL FROM:<${addr(from)}>`);
    await expect(rd, [250]);
    say(`RCPT TO:<${addr(to)}>`);
    await expect(rd, [250, 251]);
    say('DATA');
    await expect(rd, [354]);
    const msg = [
      `From: ${header(from)}`,
      `To: ${to}`,
      `Subject: ${header(subject)}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@${(addr(from).split('@')[1] || 'hms').replace(/[^\w.-]/g, '')}>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      b64(text).replace(/.{76}/g, '$&\r\n'),
    ].join('\r\n');
    socket.write(`${dataBlock(msg)}\r\n.\r\n`);
    await expect(rd, [250]);
    say('QUIT');
    socket.end();
    return { status: 'sent' };
  } catch (e) {
    socket?.destroy();
    return { status: 'failed', error: String(e.message || e).slice(0, 200) };
  }
}
