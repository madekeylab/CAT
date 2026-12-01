// 아주 작은 JSON 파일 저장소. 쓰기는 임시 파일 → rename 으로 원자적으로 처리한다.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const DEFAULT_PLAN = { name: "Starter", activeLimit: 3 };

export function emptyDb() {
  return {
    workspace: { credits: 300, plan: { ...DEFAULT_PLAN }, firstSampleFree: true },
    accounts: [],
    assets: [],
    automations: [],
    runs: [],
    results: [],
    outbox: [],
  };
}

export function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

export class Store {
  constructor(file) {
    this.file = file;
    this.db = emptyDb();
    if (file && fs.existsSync(file)) {
      this.db = { ...emptyDb(), ...JSON.parse(fs.readFileSync(file, "utf8")) };
    }
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.db, null, 2));
    fs.renameSync(tmp, this.file);
  }

  find(collection, id) {
    return this.db[collection].find((x) => x.id === id) || null;
  }

  insert(collection, doc) {
    this.db[collection].push(doc);
    this.save();
    return doc;
  }

  remove(collection, id) {
    const before = this.db[collection].length;
    this.db[collection] = this.db[collection].filter((x) => x.id !== id);
    this.save();
    return this.db[collection].length !== before;
  }
}
