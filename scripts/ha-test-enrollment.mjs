// Real HTTP enrollment smoke, against a fresh, disposable two-node lab only.
// Never print credentials, session cookies, join codes or response bodies.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

export async function runEnrollmentSmoke({ primaryUrl, standbyUrl, endpoint, restart }) {
  const nodes = [primaryUrl, standbyUrl].map((base, index) => ({
    base, name: index === 0 ? "primary" : "standby",
    password: "Aa1!" + randomBytes(24).toString("hex"),
    cookie: "",
  }));
  const [primary, standby] = nodes;
  const api = "/api/v1/settings/ha";
  async function request(node, method, path, body, expected, label) {
    const res = await fetch(node.base + path, {
      method, redirect: "manual", signal: AbortSignal.timeout(90_000),
      headers: {
        Origin: node.base,
        ...(node.cookie ? { Cookie: node.cookie } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json();
    assert([].concat(expected).includes(res.status), `${node.name}: ${label}: HTTP ${res.status}`);
    const cookie = res.headers.getSetCookie()[0];
    if (cookie) node.cookie = cookie.split(";")[0];
    console.log(`PASS ${node.name}: ${label} (HTTP ${res.status})`);
    return json;
  }
  for (const node of nodes) {
    await request(node, "GET", "/api/health", undefined, 200, "health");
    await request(node, "GET", api, undefined, 401, "unauthenticated access denied");
    await request(node, "POST", "/api/auth/register", {
      username: node.name + "admin", password: node.password, confirmPassword: node.password,
    }, 201, "fresh registration");
    assert(node.cookie, "Session cookie missing");
    await request(node, "POST", "/api/auth/register", {
      username: node.name + "other", password: node.password, confirmPassword: node.password,
    }, 403, "second registration denied");
    const status = (await request(node, "GET", api, undefined, 200, "initial HA status")).data;
    assert(status.role === "standalone" && status.enrollment.status === "none", "Expected fresh standalone status");
    await request(node, "POST", api + "/cluster", {}, 403, "elevation required");
    await request(node, "POST", "/api/v1/auth/elevate", { password: node.password }, 200, "elevation");
  }
  const cluster = (await request(primary, "POST", api + "/cluster", {}, 200, "create cluster")).data;
  assert(cluster.role === "primary" && cluster.members.length === 1, "Expected single-member primary");
  await request(primary, "POST", api + "/cluster", {}, 409, "duplicate cluster denied");
  const unused = (await request(primary, "POST", api + "/join-code", endpoint, 200, "issue invitation")).data;
  await request(primary, "DELETE", api + "/join-code", { invitationId: unused.invitationId }, 200, "cancel unused invitation");
  const invitation = (await request(primary, "POST", api + "/join-code", endpoint, 200, "issue replacement invitation")).data;
  for (const label of ["claim over real pinned TLS", "repeat claim is idempotent"]) {
    const claim = (await request(standby, "POST", api + "/join", { code: invitation.code }, 200, label)).data;
    assert(claim.status === "claimed", "Expected claimed");
  }
  const a = (await request(primary, "GET", api, undefined, 200, "primary enrollment status")).data;
  const b = (await request(standby, "GET", api, undefined, 200, "joining enrollment status")).data;
  const pending = (await request(primary, "GET", api + "/join-code", undefined, 200, "review pending identity")).data.pending;
  assert(a.role === "primary" && a.members.length === 1 && a.enrollment.status === "pending", "Expected pending primary");
  assert(b.role === "standalone" && b.enrollment.status === "claimed" && !b.sharedWrites, "Joining node must remain fenced");
  assert(b.nodeId && pending.nodeId === b.nodeId && pending.invitationId === invitation.invitationId, "Connecting identity mismatch");
  console.log("PASS matching node identities; membership remains provisional");
  await request(primary, "DELETE", api + "/join-code", { invitationId: invitation.invitationId }, 409, "claimed invite protected");
  await request(primary, "POST", api + "/switchover", {}, [409, 503], "unsafe switchover denied");
  if (restart) {
    await restart();
    const a2 = (await request(primary, "GET", api, undefined, 200, "primary session and status after restart")).data;
    const b2 = (await request(standby, "GET", api, undefined, 200, "joining session and status after restart")).data;
    assert(a2.nodeId === a.nodeId && a2.enrollment.status === "pending", "Primary persistence mismatch");
    assert(b2.nodeId === b.nodeId && b2.enrollment.status === "claimed" && !b2.sharedWrites, "Joining persistence mismatch");
    console.log("PASS persisted identities, sessions and enrollment after restart");
  }
  console.log("Enrollment smoke passed (not admission, data replication or failover).");
}
