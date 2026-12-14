import pg from "pg";

const databases = [
  ["sentineldesk", "MAIN"], ["sentineldesk_demo", "DEMO"], ["sentineldesk_test", "TEST"],
];
const credentials = databases.flatMap(([db, scope]) => [
  [db + "_runtime", process.env["DB_" + scope + "_APP_PASSWORD"], 24],
  [db + "_owner", process.env["DB_" + scope + "_MIGRATE_PASSWORD"], 6],
]);
const passwords = credentials.map(([, password]) => password);
if (passwords.some((password) => !/^[a-f0-9]{64}$/.test(password ?? "")) || new Set(passwords).size !== credentials.length) {
  throw new Error("Six distinct SentinelDesk database passwords are required.");
}
const adminConfig = {
  host: process.env.DB_PROVISION_HOST ?? "127.0.0.1",
  port: Number(process.env.DESK_PG_PORT ?? 5432),
  user: "postgres", password: process.env.DB_ROOT_PASSWORD, connectionTimeoutMillis: 5000,
};
const admin = new pg.Client({ ...adminConfig, database: "postgres" });
await admin.connect();
try {
  // Serialize initialization and upgrades of this dedicated cluster.
  await admin.query("SELECT pg_advisory_lock(2128414105)");
  const { rows: otherDatabases } = await admin.query(
    "SELECT datname FROM pg_database WHERE NOT (datname = ANY($1))",
    [["postgres", "template0", "template1", ...databases.map(([db]) => db)]],
  );
  if (otherDatabases.length) throw new Error("A dedicated SentinelDesk cluster is required.");
  const roleExists = async (role) => (await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])).rowCount > 0;
  for (const role of ["sentineldesk_app", "sentineldesk_analyst"]) {
    if (!await roleExists(role)) await admin.query("CREATE ROLE " + role + " NOLOGIN");
  }
  const { rows: legacyMemberships } = await admin.query(`SELECT 1 FROM pg_auth_members
    WHERE roleid IN (SELECT oid FROM pg_roles WHERE rolname IN ('sentineldesk_app', 'sentineldesk_migrate'))`);
  if (legacyMemberships.length) throw new Error("Review memberships of legacy SentinelDesk roles before upgrade.");
  for (const [role, password, limit] of credentials) {
    if (!await roleExists(role)) await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}' CONNECTION LIMIT ${limit}`);
  }

  for (const db of ["postgres", "template0", "template1"]) await admin.query(`REVOKE CONNECT ON DATABASE ${db} FROM PUBLIC`);
  for (const [db] of databases) {
    const owner = db + "_owner";
    if (!(await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [db])).rowCount) {
      await admin.query(`CREATE DATABASE ${db} OWNER ${owner}`);
    }
    await admin.query(`ALTER DATABASE ${db} OWNER TO ${owner};
      REVOKE ALL ON DATABASE ${db} FROM PUBLIC, sentineldesk_app;
      GRANT CONNECT ON DATABASE ${db} TO ${db}_runtime`);
  }
  if (await roleExists("sentineldesk_migrate")) {
    const { rows: sharedObjects } = await admin.query(`SELECT 1 FROM pg_tablespace t JOIN pg_roles r ON r.oid = t.spcowner
      WHERE r.rolname = 'sentineldesk_migrate'
      UNION ALL SELECT 1 FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
      WHERE r.rolname = 'sentineldesk_migrate'`);
    if (sharedObjects.length) throw new Error("Review shared objects owned by the legacy migrator before upgrade.");
    await admin.query("ALTER ROLE sentineldesk_migrate NOLOGIN PASSWORD NULL");
    for (const [db] of databases) {
      const local = new pg.Client({ ...adminConfig, database: db });
      await local.connect();
      try { await local.query(`REASSIGN OWNED BY sentineldesk_migrate TO ${db}_owner`); }
      finally { await local.end(); }
    }
  }
  await admin.query("ALTER ROLE sentineldesk_app NOLOGIN PASSWORD NULL");
  console.log("SentinelDesk database roles provisioned.");
} catch (error) {
  // PostgreSQL diagnostics may include the role-creation statement.
  console.error("Database provisioning failed:", error.code ?? error.message);
  process.exitCode = 1;
} finally {
  await admin.end();
}
