import { createHash } from 'node:crypto';

const schemas = [
  'analytics_identity',
  'analytics_reporting',
  'analytics_source',
];
export const owner = 'tealeaf_p5_migrator';
export const reader = 'tealeaf_p5_reader';
export const digest = (value) =>
  createHash('sha256').update(value).digest('hex');

export async function catalog(client) {
  const {
    rows,
  } = await client.query(
    `
    WITH relations AS (
      SELECT c.*, n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname = ANY($1::text[])
    )
    SELECT
      (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.nspname) FROM (
        SELECT nspname, pg_get_userbyid(nspowner) owner, nspacl::text acl
        FROM pg_namespace WHERE nspname=ANY($1::text[])) s) schemas,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.nspname,t.relname) FROM (
        SELECT nspname,relname,relkind,pg_get_userbyid(relowner) owner,
               relacl::text acl,relrowsecurity,relforcerowsecurity,relpersistence
        FROM relations WHERE relkind NOT IN ('i','I')) t) tables,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.nspname,a.relname,a.attnum) FROM (
        SELECT r.nspname,r.relname,a.attnum,a.attname,a.attnotnull,
          format_type(a.atttypid,a.atttypmod) type,a.attidentity,a.attgenerated,
          pg_get_expr(d.adbin,d.adrelid) default_expr
        FROM relations r JOIN pg_attribute a ON a.attrelid=r.oid
        LEFT JOIN pg_attrdef d ON d.adrelid=r.oid AND d.adnum=a.attnum
        WHERE r.relkind='r' AND a.attnum>0 AND NOT a.attisdropped) a) columns,
      (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.nspname,k.relname,k.conname) FROM (
        SELECT r.nspname,r.relname,k.conname,k.contype,k.convalidated,k.condeferrable,k.condeferred,
               pg_get_constraintdef(k.oid) definition
        FROM relations r JOIN pg_constraint k ON k.conrelid=r.oid) k) constraints,
      (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.nspname,i.relname,i.definition) FROM (
        SELECT r.nspname,r.relname,i.indisvalid,i.indisready,i.indisunique,i.indisprimary,
          pg_get_indexdef(i.indexrelid) definition
        FROM relations r JOIN pg_index i ON i.indexrelid=r.oid) i) indexes,
      (SELECT count(*)::int FROM pg_trigger t JOIN relations r ON r.oid=t.tgrelid
       WHERE NOT t.tgisinternal) triggers,
      (SELECT count(*)::int FROM pg_policy p JOIN relations r ON r.oid=p.polrelid) policies
  `,
    [schemas],
  );
  const [shape] = rows;
  if (rows.length !== 1 || !shape ||
      !['schemas', 'tables', 'columns', 'constraints', 'indexes'].every(
        key => Array.isArray(shape[key]) && shape[key].length > 0,
      ) ||
      ![shape.triggers, shape.policies].every(count => Number.isSafeInteger(count) && count >= 0)) {
    throw new Error('Required application catalog information is unavailable.');
  }
  return { ...shape, fingerprint: digest(JSON.stringify(shape)) };
}
