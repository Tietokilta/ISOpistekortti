import { describe, it } from "node:test";
import assert from "node:assert/strict";

const BASE_URL = (process.env.BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || "smokeadmin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "alicepass";

class CookieJar {
  #cookies = new Map();

  updateFromResponse(response) {
    const setCookies = response.headers.getSetCookie?.() ?? [];
    for (const header of setCookies) {
      const [pair, ...attrs] = header.split(";").map((part) => part.trim());
      const eq = pair.indexOf("=");
      if (eq === -1) continue;
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      const expired = attrs.some((attr) => {
        const lower = attr.toLowerCase();
        return (
          lower === "max-age=0" ||
          (lower.startsWith("expires=") && Date.parse(attr.slice("expires=".length)) <= Date.now())
        );
      });
      if (expired || value === "") {
        this.#cookies.delete(name);
      } else {
        this.#cookies.set(name, value);
      }
    }
  }

  get(name) {
    return this.#cookies.get(name);
  }

  delete(name) {
    this.#cookies.delete(name);
  }

  toHeader() {
    return Array.from(this.#cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
}

async function request(path, { method = "GET", body, jar, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (body !== undefined) {
    reqHeaders["content-type"] = "application/json";
  }
  if (jar) {
    const cookieHeader = jar.toHeader();
    if (cookieHeader) {
      reqHeaders.cookie = cookieHeader;
    }
  }

  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });

  if (jar) {
    jar.updateFromResponse(response);
  }

  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Non-JSON response (e.g. HTML or JS asset)
  }
  return { response, text, json };
}

describe("ISOpistekortti API & static serving smoke tests", () => {
  const suffix = Date.now().toString(36).slice(-5);
  const username = `smoke_${suffix}`;
  const initialPassword = "SmokePassword1";
  const updatedPassword = "SmokePassword2";
  const userJar = new CookieJar();
  const adminJar = new CookieJar();

  it("serves built frontend index.html with strong ETag, static assets, and SPA fallback", async () => {
    const root = await request("/");
    assert.equal(root.response.status, 200);
    assert.match(root.response.headers.get("content-type") || "", /text\/html/);
    assert.match(root.text, /<div id="root"><\/div>/);

    const etag = root.response.headers.get("etag") || "";
    assert.match(etag, /^"?[0-9a-f]{64}"?$/, `expected strong SHA-256 ETag, got: ${etag}`);

    const assetMatches = [...root.text.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)];
    assert.ok(assetMatches.length >= 2, "expected built JS and CSS assets referenced in index.html");
    for (const [, assetPath] of assetMatches) {
      const asset = await request(assetPath);
      assert.equal(asset.response.status, 200, `asset ${assetPath} should return 200`);
      assert.ok(asset.text.length > 0, `asset ${assetPath} should not be empty`);
    }

    const spaFallback = await request("/client-side-route");
    assert.equal(spaFallback.response.status, 200);
    assert.match(spaFallback.response.headers.get("content-type") || "", /text\/html/);

    const unknownApi = await request("/api/does-not-exist");
    assert.equal(unknownApi.response.status, 404);
    assert.equal(unknownApi.json?.error, "Unknown endpoint");
  });

  it("rejects unauthenticated requests to protected endpoints", async () => {
    for (const endpoint of ["/api/users/user_info", "/api/tasks/task_user", "/api/admin/tasks"]) {
      const res = await request(endpoint);
      assert.equal(res.response.status, 401, `${endpoint} should require auth`);
    }
  });

  it("validates signup, enforces case-insensitive unique usernames, and issues auth cookies", async () => {
    const weakPw = await request("/api/signup", {
      method: "POST",
      body: { username, name: "Smoke User", password: "weak" },
    });
    assert.equal(weakPw.response.status, 400);

    const signup = await request("/api/signup", {
      method: "POST",
      body: { username, name: "Smoke User", password: initialPassword },
      jar: userJar,
    });
    assert.equal(signup.response.status, 201);
    assert.equal(signup.json?.user?.username, username);
    assert.equal(signup.json?.user?.is_admin, false);
    assert.ok(userJar.get("accessToken"), "accessToken cookie should be set");
    assert.ok(userJar.get("refreshToken"), "refreshToken cookie should be set");

    const duplicateCase = await request("/api/signup", {
      method: "POST",
      body: { username: username.toUpperCase(), name: "Dup User", password: initialPassword },
    });
    assert.equal(duplicateCase.response.status, 409);

    const info = await request("/api/users/user_info", { jar: userJar });
    assert.equal(info.response.status, 200);
    assert.equal(info.json?.username, username);
    assert.equal(info.json?.name, "Smoke User");
    assert.equal(info.json?.is_admin, false);
  });

  it("rotates refresh tokens when accessToken is absent and revokes them on logout", async () => {
    const oldRefresh = userJar.get("refreshToken");
    userJar.delete("accessToken");

    const refreshed = await request("/api/users/user_info", { jar: userJar });
    assert.equal(refreshed.response.status, 200);
    assert.equal(refreshed.json?.username, username);
    const rotatedRefresh = userJar.get("refreshToken");
    assert.ok(userJar.get("accessToken"), "new accessToken should be issued");
    assert.ok(rotatedRefresh && rotatedRefresh !== oldRefresh, "refreshToken should rotate");

    const logout = await request("/api/logout", { method: "POST", jar: userJar });
    assert.equal(logout.response.status, 200);

    const revokedJar = new CookieJar();
    const afterLogout = await request("/api/users/user_info", {
      jar: revokedJar,
      headers: { cookie: `refreshToken=${rotatedRefresh}` },
    });
    assert.equal(afterLogout.response.status, 401);
  });

  it("authenticates login, supports password change, and blocks non-admins from admin routes", async () => {
    const badLogin = await request("/api/login", {
      method: "POST",
      body: { username, password: "WrongPassword1" },
    });
    assert.equal(badLogin.response.status, 401);

    const login = await request("/api/login", {
      method: "POST",
      body: { username, password: initialPassword },
      jar: userJar,
    });
    assert.equal(login.response.status, 200);

    const pwChange = await request("/api/users/password", {
      method: "POST",
      body: { password: updatedPassword },
      jar: userJar,
    });
    assert.equal(pwChange.response.status, 200);

    const oldPwLogin = await request("/api/login", {
      method: "POST",
      body: { username, password: initialPassword },
    });
    assert.equal(oldPwLogin.response.status, 401);

    const newPwLogin = await request("/api/login", {
      method: "POST",
      body: { username, password: updatedPassword },
      jar: userJar,
    });
    assert.equal(newPwLogin.response.status, 200);

    const forbiddenAdmin = await request("/api/admin/tasks", { jar: userJar });
    assert.equal(forbiddenAdmin.response.status, 401);
  });

  it("exercises admin task CRUD, DB task_user triggers, and user/admin approval workflow", async () => {
    const adminLogin = await request("/api/login", {
      method: "POST",
      body: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
      jar: adminJar,
    });
    assert.equal(adminLogin.response.status, 200);
    assert.equal(adminLogin.json?.is_admin, true);

    const selfTaskRes = await request("/api/admin/tasks", {
      method: "POST",
      body: {
        title: `Self Task ${suffix}`,
        description: "Auto-approved smoke task",
        needs_admin_approval: false,
      },
      jar: adminJar,
    });
    assert.equal(selfTaskRes.response.status, 201);
    const selfTask = selfTaskRes.json;

    const approvalTaskRes = await request("/api/admin/tasks", {
      method: "POST",
      body: {
        title: `Approval Task ${suffix}`,
        description: "Admin-approved smoke task",
        needs_admin_approval: true,
      },
      jar: adminJar,
    });
    assert.equal(approvalTaskRes.response.status, 201);
    const approvalTask = approvalTaskRes.json;

    // Existing user receives task_user rows via after_task_insert_create_task_users trigger
    const userTasksBefore = await request("/api/tasks/task_user", { jar: userJar });
    assert.equal(userTasksBefore.response.status, 200);
    assert.equal(
      userTasksBefore.json.find((t) => t.task_id === selfTask.id)?.status,
      "not_done"
    );
    assert.equal(
      userTasksBefore.json.find((t) => t.task_id === approvalTask.id)?.status,
      "not_done"
    );

    // New user created after tasks receives task_user rows via after_user_insert_create_task_users trigger
    const secondUserJar = new CookieJar();
    const secondSignup = await request("/api/signup", {
      method: "POST",
      body: { username: `smoke2_${suffix}`, name: "Second User", password: initialPassword },
      jar: secondUserJar,
    });
    assert.equal(secondSignup.response.status, 201);
    const secondUserTasks = await request("/api/tasks/task_user", { jar: secondUserJar });
    assert.equal(secondUserTasks.response.status, 200);
    assert.ok(secondUserTasks.json.some((t) => t.task_id === selfTask.id));
    assert.ok(secondUserTasks.json.some((t) => t.task_id === approvalTask.id));

    // User marks self-approved task done
    const markSelfDone = await request("/api/tasks/task_user", {
      method: "POST",
      body: { task_id: selfTask.id, new_task_status: "done" },
      jar: userJar,
    });
    assert.equal(markSelfDone.response.status, 200);

    // User cannot bypass admin approval
    const illegalApprove = await request("/api/tasks/task_user", {
      method: "POST",
      body: { task_id: approvalTask.id, new_task_status: "done" },
      jar: userJar,
    });
    assert.equal(illegalApprove.response.status, 400);

    // User requests admin approval
    const requestApproval = await request("/api/tasks/task_user", {
      method: "POST",
      body: { task_id: approvalTask.id, new_task_status: "requesting" },
      jar: userJar,
    });
    assert.equal(requestApproval.response.status, 200);

    // Admin sees and approves request
    const requested = await request("/api/admin/requested_tasks", { jar: adminJar });
    assert.equal(requested.response.status, 200);
    const pending = requested.json?.requested_tasks?.find(
      (row) => row.username === username && row.task_id === approvalTask.id
    );
    assert.ok(pending?.task_user_id, "requested task should appear in admin queue");

    const approve = await request(`/api/admin/task_user/${pending.task_user_id}`, {
      method: "PATCH",
      body: { new_task_status: "done" },
      jar: adminJar,
    });
    assert.equal(approve.response.status, 200);

    // Verify completed status and admin users summary
    const userTasksAfter = await request("/api/tasks/task_user", { jar: userJar });
    assert.equal(
      userTasksAfter.json.find((t) => t.task_id === selfTask.id)?.status,
      "done"
    );
    assert.equal(
      userTasksAfter.json.find((t) => t.task_id === approvalTask.id)?.status,
      "done"
    );

    const adminUsers = await request("/api/admin/users", { jar: adminJar });
    assert.equal(adminUsers.response.status, 200);
    const userSummary = adminUsers.json?.users?.find((u) => u.username === username);
    assert.ok(Number(userSummary?.completed_tasks) >= 2);

    // Admin update & delete task
    const updateTask = await request("/api/admin/tasks", {
      method: "PUT",
      body: {
        task_id: selfTask.id,
        title: `Self Task Updated ${suffix}`,
        description: "Updated description",
        needs_admin_approval: false,
      },
      jar: adminJar,
    });
    assert.equal(updateTask.response.status, 201);

    const deleteTask = await request(`/api/admin/tasks/${approvalTask.id}`, {
      method: "DELETE",
      jar: adminJar,
    });
    assert.equal(deleteTask.response.status, 200);

    const allTasks = await request("/api/admin/tasks", { jar: adminJar });
    assert.equal(allTasks.response.status, 200);
    assert.ok(!allTasks.json.tasks.some((t) => t.id === approvalTask.id));
  });
});
