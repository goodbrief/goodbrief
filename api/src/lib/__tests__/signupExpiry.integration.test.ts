import {beforeEach,describe,it,expect} from "vitest";
import type { Pool } from "pg";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { createHash } from "node:crypto";
import { APPROVE_SIGNUP_SQL as approve } from "../signupDecision.js";
import {REJECTION_CLAIM_SQL} from "../rejectedSignup.js";

const databaseUrl=process.env.MCP_TEST_DATABASE_URL;
const digest = createHash("sha256").update("fixture").digest("hex");
let pool:Pool;
describe.skipIf(!databaseUrl)("Signup expiry and approval races (isolated PostgreSQL)",()=>{
  useBaselineDatabase(databaseUrl, db => { pool = db; });
  beforeEach(async()=>{await pool.query("TRUNCATE profiles CASCADE");});
  const seed=(hours:number,approved=false)=>pool.query("INSERT INTO profiles(user_id,approved,approval_token_digest,created_at,approval_expires_at) VALUES ('user',$1,$2,now()-$3*interval '1 hour',now() - $3*interval '1 hour' + interval '24 hours')",[approved,digest,hours]);
  it("expires only unapproved profiles at least 24h old",async()=>{
    await seed(23.99);expect((await pool.query(REJECTION_CLAIM_SQL,["user",null])).rowCount).toBe(0);
    await pool.query("UPDATE profiles SET created_at=now()-interval '24 hours'");
    expect((await pool.query(REJECTION_CLAIM_SQL,["user",null])).rowCount).toBe(1);
    expect((await pool.query("SELECT approved,approval_token_digest,signup_rejected_at FROM profiles")).rows[0]).toMatchObject({approved:false,approval_token_digest:null,signup_rejected_at:expect.any(Date)});
  });
  it("never expires approved users regardless of age",async()=>{
    await seed(1000,true);expect((await pool.query(REJECTION_CLAIM_SQL,["user",null])).rowCount).toBe(0);
  });
  it("manual rejection can precede the deadline and remains retryable",async()=>{
    await seed(1);expect((await pool.query(REJECTION_CLAIM_SQL,["user",digest])).rowCount).toBe(1);
    expect((await pool.query(REJECTION_CLAIM_SQL,["user",null])).rowCount).toBe(1);
    expect((await pool.query(approve,["user",digest])).rowCount).toBe(0);
  });
  it("cannot approve an expired token before the daily sweep",async()=>{
    await seed(25);expect((await pool.query(approve,["user",digest])).rowCount).toBe(0);
    expect((await pool.query(REJECTION_CLAIM_SQL,["user",digest])).rowCount).toBe(0);
  });
  for(const winner of ["approval","rejection"]){
    it(`keeps the ${winner} winner when approval and manual denial race`,async()=>{
      await seed(1);
      const first=await pool.connect(),second=await pool.connect();
      try {
        await first.query("BEGIN");
        const winningSql=winner==="approval"?approve:REJECTION_CLAIM_SQL;
        const losingSql=winner==="approval"?REJECTION_CLAIM_SQL:approve;
        expect((await first.query(winningSql,["user",digest])).rowCount).toBe(1);
        const losing=second.query(losingSql,["user",digest]);
        await first.query("COMMIT");
        expect((await losing).rowCount).toBe(0);
      } finally {await first.query("ROLLBACK");first.release();second.release();}
    });
  }
});
