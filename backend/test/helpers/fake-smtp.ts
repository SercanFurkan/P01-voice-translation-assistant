import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

export type SmtpMode = 'accept' | 'auth-535' | 'drop-after-ehlo' | 'rcpt-451' | 'rcpt-550';

export interface ReceivedMail {
  user: string | null;
  from: string;
  to: string[];
  data: string;
}

/** Minimal SMTP server on 127.0.0.1 (no TLS, AUTH PLAIN/LOGIN). Behaviour is chosen with `mode`. */
export class FakeSmtp {
  mode: SmtpMode = 'accept';
  readonly mails: ReceivedMail[] = [];
  /** Every client command line, secrets included (what the server saw). */
  readonly commands: string[] = [];
  port = 0;
  private server!: Server;
  private readonly sockets = new Set<Socket>();

  async start(): Promise<this> {
    this.server = createServer((socket) => this.serve(socket));
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }

  async close(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private serve(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => {});
    const reply = (line: string): void => void socket.write(`${line}\r\n`);
    let buffer = '';
    let inData = false;
    let data = '';
    let user: string | null = null;
    let from = '';
    let to: string[] = [];
    let authStep: 'login-user' | 'login-pass' | null = null;
    reply('220 fake.smtp ESMTP');

    const onLine = (line: string): void => {
      if (inData) {
        if (line === '.') {
          inData = false;
          this.mails.push({ user, from, to, data });
          data = '';
          reply('250 2.0.0 queued');
        } else data += (line.startsWith('..') ? line.slice(1) : line) + '\r\n';
        return;
      }
      if (authStep === 'login-user') {
        user = Buffer.from(line, 'base64').toString('utf8');
        authStep = 'login-pass';
        reply('334 UGFzc3dvcmQ6');
        return;
      }
      if (authStep === 'login-pass') {
        this.commands.push(`AUTH-PASS ${Buffer.from(line, 'base64').toString('utf8')}`);
        authStep = null;
        reply(this.mode === 'auth-535' ? '535 5.7.8 Authentication credentials invalid' : '235 2.7.0 Authentication successful');
        return;
      }
      this.commands.push(line);
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === 'EHLO' || cmd === 'HELO') {
        if (this.mode === 'drop-after-ehlo') {
          socket.destroy();
          return;
        }
        socket.write('250-fake.smtp\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n');
      } else if (cmd === 'AUTH') {
        const parts = line.split(' ');
        if (parts[1]?.toUpperCase() === 'PLAIN' && parts[2]) {
          const [, u] = Buffer.from(parts[2], 'base64').toString('utf8').split('\u0000');
          user = u ?? null;
          this.commands.push(`AUTH-PLAIN ${Buffer.from(parts[2], 'base64').toString('utf8').replace(/\u0000/g, ' ')}`);
          reply(this.mode === 'auth-535' ? '535 5.7.8 Authentication credentials invalid' : '235 2.7.0 Authentication successful');
        } else {
          authStep = 'login-user';
          reply('334 VXNlcm5hbWU6');
        }
      } else if (cmd === 'MAIL') {
        from = line;
        to = [];
        reply('250 2.1.0 ok');
      } else if (cmd === 'RCPT') {
        if (this.mode === 'rcpt-451') reply('451 4.3.0 try again later');
        else if (this.mode === 'rcpt-550') reply('550 5.1.1 no such user');
        else {
          to.push(line);
          reply('250 2.1.5 ok');
        }
      } else if (cmd === 'DATA') {
        inData = true;
        reply('354 end with <CRLF>.<CRLF>');
      } else if (cmd === 'RSET') reply('250 ok');
      else if (cmd === 'QUIT') {
        reply('221 bye');
        socket.end();
      } else reply('250 ok');
    };

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let i: number;
      while ((i = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        onLine(line);
      }
    });
  }
}
