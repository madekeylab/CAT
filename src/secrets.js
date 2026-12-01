// 계정 토큰·비밀번호를 AES-256-GCM 으로 암호화해 저장한다. 키는 CAT_SECRET_KEY 에서 만든다.
import crypto from "node:crypto";

function key() {
  const raw = process.env.CAT_SECRET_KEY;
  if (!raw || raw.length < 16) {
    throw new Error("실제 계정을 연결하려면 서버에 CAT_SECRET_KEY(16자 이상)를 설정해야 해요.");
  }
  return crypto.createHash("sha256").update(raw).digest();
}

export function hasSecretKey() {
  return Boolean(process.env.CAT_SECRET_KEY && process.env.CAT_SECRET_KEY.length >= 16);
}

export function seal(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}

export function open(sealed) {
  const [v, iv, tag, data] = String(sealed).split(".");
  if (v !== "v1") throw new Error("알 수 없는 암호화 형식이에요.");
  const d = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8"));
}
