import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import jwt from "jsonwebtoken";
import type { NextFunction, Request, Response } from "express";
import type { Db, Row } from "./db.ts";
import type { User } from "../shared/types.ts";
import { HttpError } from "./errors.ts";
import { looksAbusive } from "./ai/moderation.ts";

const N = 16384;
const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((res, rej) => scrypt(password, salt, 32, { N, r: 8, p: 1 }, (e, k) => (e ? rej(e) : res(k))));

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64")}$${(await derive(password, salt)).toString("base64")}`;
}
export async function verifyPassword(password: string, stored: string) {
  const [, salt, key] = stored.split("$");
  return timingSafeEqual(await derive(password, Buffer.from(salt!, "base64")), Buffer.from(key!, "base64"));
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const OFFICIAL = /\b(admin|administrator|moderator|official)\b|^(mod|support|system)$|krikbuzz/u;
const toUser = (r: Row): User => ({ id: r.id, email: r.email, name: r.name, role: r.role });
const badInput = (message: string) => new HttpError(400, "invalid_input", message);

export class Auth {
  private readonly db: Db;
  private readonly secret: string;
  private readonly dummy = hashPassword(randomUUID());
  constructor(db: Db, secret: string) { this.db = db; this.secret = secret; }

  /** Creates or refreshes the admin named in the environment. This is the only way to become an admin. */
  async seedAdmin(email: string, password: string) {
    const hash = await hashPassword(password);
    await this.db.query(
      `INSERT INTO users (id, email, name, password_hash, role) VALUES ($1, $2, 'Admin', $3, 'admin')
       ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = EXCLUDED.password_hash`,
      [randomUUID(), email.trim().toLowerCase(), hash]);
    // Changing ADMIN_EMAIL must not leave the previous admin in place.
    await this.db.query("UPDATE users SET role = 'fan' WHERE role = 'admin' AND email <> $1", [email.trim().toLowerCase()]);
  }

  private session(user: User) {
    return { token: jwt.sign({}, this.secret, { subject: user.id, expiresIn: "7d", algorithm: "HS256" }), user };
  }

  async signup(body: any) {
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const name = typeof body?.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
    const password = body?.password;
    if (!EMAIL.test(email) || email.length > 254) throw badInput("Enter a valid email address.");
    if (typeof password !== "string" || password.length < 8) throw badInput("Use a password of at least 8 characters.");
    if (password.length > 200) throw badInput("Use a password of at most 200 characters.");
    if (!name || name.length > 40) throw badInput("Enter a name of 1 to 40 characters.");
    // Every fan sees names in chat and on the leaderboard.
    const plain = name.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").toLowerCase();
    if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(plain)) throw badInput("Use a name with at least one visible letter or number.");
    if (OFFICIAL.test(plain)) throw new HttpError(422, "reserved_name", "That name sounds official. Please choose another.");
    if (looksAbusive(name)) throw new HttpError(422, "abusive_name", "That name can't be used here. Please choose another.");
    // The role is always `fan`. A role sent by the client is ignored.
    const [row] = await this.db.query(
      "INSERT INTO users (id, email, name, password_hash) VALUES ($1,$2,$3,$4) ON CONFLICT (email) DO NOTHING RETURNING *",
      [randomUUID(), email, name, await hashPassword(password)]);
    if (!row) throw new HttpError(409, "email_taken", "An account with that email already exists. Log in instead.");
    return this.session(toUser(row));
  }

  async login(body: any) {
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = body?.password;
    if (!email || typeof password !== "string" || !password) throw badInput("Enter your email and password.");
    const [row] = await this.db.query("SELECT * FROM users WHERE email = $1", [email]);
    // Hash even when the email is unknown, so the response time does not reveal who has an account.
    const ok = await verifyPassword(password.slice(0, 200), row?.password_hash ?? (await this.dummy));
    if (!row || !ok) throw new HttpError(401, "bad_credentials", "The email or password is wrong.");
    return this.session(toUser(row));
  }

  private async userFrom(req: Request): Promise<User | null> {
    const token = /^Bearer (.+)$/i.exec(req.headers.authorization ?? "")?.[1];
    if (!token) return null;
    let id: string;
    try { id = String((jwt.verify(token, this.secret, { algorithms: ["HS256"] }) as jwt.JwtPayload).sub); } catch { return null; }
    // The role comes from the database, never from the token, so a demoted admin loses access at once.
    const [row] = await this.db.query("SELECT * FROM users WHERE id = $1", [id]);
    return row ? toUser(row) : null;
  }

  optional = async (req: Request, res: Response, next: NextFunction) => {
    res.locals.user = await this.userFrom(req);
    next();
  };
  required = async (req: Request, res: Response, next: NextFunction) => {
    const user = await this.userFrom(req);
    if (!user) throw new HttpError(401, "unauthorized", "Log in to do this.");
    res.locals.user = user;
    next();
  };
  admin = (_req: Request, res: Response, next: NextFunction) => {
    if ((res.locals.user as User).role !== "admin") throw new HttpError(403, "forbidden", "Only an admin can do this.");
    next();
  };
}
