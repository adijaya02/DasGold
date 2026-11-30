// Ubah angka ini sesuai batas jam idle yang diinginkan (contoh: 2 = 2 jam)
const IDLE_TIMEOUT_HOURS = 1;
const IDLE_TIMEOUT_MS = IDLE_TIMEOUT_HOURS * 60 * 60 * 1000;
const ACTIVITY_THROTTLE_MS = 15 * 1000;
const IDLE_CHECK_INTERVAL_MS = 30 * 1000;

const SESSION_CACHE_KEY = "golddash_session_cache";
const SESSION_CACHE_TTL = 5 * 60 * 1000;
const LAST_ACTIVITY_KEY = "golddash_last_activity";

let lastActivityWrite = 0;
let isLoggingOut = false;

function getLastActivity() {
    try {
        const raw = localStorage.getItem(LAST_ACTIVITY_KEY);
        const ts = Number(raw);
        return Number.isFinite(ts) && ts > 0 ? ts : 0;
    } catch {
        return 0;
    }
}

function isIdleExpired() {
    const lastTs = getLastActivity();
    if (!lastTs) return false;
    return Date.now() - lastTs > IDLE_TIMEOUT_MS;
}

function touchActivity(force = false) {
    if (isLoggingOut) return;

    const now = Date.now();
    if (!force && now - lastActivityWrite < ACTIVITY_THROTTLE_MS) {
        return;
    }

    lastActivityWrite = now;
    try {
        localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
    } catch {}
}

function clearActivityStorage() {
    try {
        localStorage.removeItem(LAST_ACTIVITY_KEY);
    } catch {}
}

function getCachedSession() {
    try {
        const raw = sessionStorage.getItem(SESSION_CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.role || Date.now() - parsed.ts > SESSION_CACHE_TTL) {
            sessionStorage.removeItem(SESSION_CACHE_KEY);
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

function setCachedSession(role) {
    try {
        sessionStorage.setItem(
            SESSION_CACHE_KEY,
            JSON.stringify({ role: role || "viewer", ts: Date.now() })
        );
    } catch {}
}

function clearCachedSession() {
    try {
        sessionStorage.removeItem(SESSION_CACHE_KEY);
    } catch {}
}

function applyRolePermissions(role) {
    if (role !== "admin") {
        document.querySelectorAll('.menu a[href*="investasi"]').forEach((link) => {
            const listItem = link.closest("li");
            if (listItem) {
                listItem.remove();
            } else {
                link.remove();
            }
        });
    }
}

function onDomReady(callback) {
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", callback);
    } else {
        callback();
    }
}

function checkIdleTimeout() {
    if (isLoggingOut) return;
    if (isIdleExpired()) {
        handleLogout(null, "idle");
    }
}

function initIdleWatcher() {
    const activityEvents = [
        "mousemove",
        "mousedown",
        "keydown",
        "scroll",
        "touchstart",
        "click"
    ];

    activityEvents.forEach((eventName) => {
        window.addEventListener(eventName, () => {
            if (isIdleExpired()) {
                handleLogout(null, "idle");
                return;
            }
            touchActivity(false);
        }, { passive: true });
    });

    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
            if (isIdleExpired()) {
                handleLogout(null, "idle");
            } else {
                touchActivity(true);
            }
        }
    });

    window.addEventListener("storage", (e) => {
        if (e.key === LAST_ACTIVITY_KEY && !e.newValue && !isLoggingOut) {
            clearCachedSession();
            window.location.replace("login.html?reason=idle");
        }
    });

    setInterval(checkIdleTimeout, IDLE_CHECK_INTERVAL_MS);
}

(async function checkUserSession() {
    const currentPath = window.location.pathname.toLowerCase();
    if (currentPath.includes("login")) return;

    if (isIdleExpired()) {
        document.documentElement.style.visibility = "hidden";
        handleLogout(null, "idle");
        return;
    }

    const cached = getCachedSession();

    if (cached) {
        if (cached.role !== "admin" && currentPath.includes("investasi")) {
            window.location.replace("dashboard.html");
            return;
        }
        touchActivity(true);
        onDomReady(() => applyRolePermissions(cached.role));
    } else {
        document.documentElement.style.visibility = "hidden";
    }

    initIdleWatcher();

    try {
        const res = await fetch(`/api/check-auth?t=${Date.now()}`, {
            credentials: "same-origin",
            cache: "no-store"
        });

        if (!res.ok) {
            clearCachedSession();
            clearActivityStorage();
            window.location.replace("login.html");
            return;
        }

        const data = await res.json();
        const role = data.role || "viewer";
        setCachedSession(role);
        touchActivity(true);

        if (role !== "admin" && currentPath.includes("investasi")) {
            window.location.replace("dashboard.html");
            return;
        }

        onDomReady(() => {
            applyRolePermissions(role);
            document.documentElement.style.visibility = "visible";
        });
    } catch (err) {
        console.error("Auth check failed:", err);
        if (!cached) {
            clearCachedSession();
            clearActivityStorage();
            window.location.replace("login.html");
        }
    }
})();

async function handleLogout(e, reason = "manual") {
    if (e) e.preventDefault();
    if (isLoggingOut) return;
    isLoggingOut = true;

    clearCachedSession();
    clearActivityStorage();

    onDomReady(() => {
        if (!document.body) return;
        const overlay = document.createElement("div");
        overlay.style.cssText =
            "position:fixed;inset:0;background:#04264a;color:#fff;display:flex;align-items:center;justify-content:center;text-align:center;padding:20px;font-family:Poppins,sans-serif;font-size:15px;z-index:99999;opacity:0;transition:opacity .15s ease;";
        overlay.textContent =
            reason === "idle"
                ? "Sesi berakhir karena lama tidak ada aktivitas..."
                : "Keluar dari akun...";
        document.body.appendChild(overlay);
        requestAnimationFrame(() => (overlay.style.opacity = "1"));
    });

    try {
        sessionStorage.setItem("just_logged_out", "1");
        await fetch("/api/logout", {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store"
        });
    } catch (err) {
        console.error("Logout error:", err);
    } finally {
        const targetUrl =
            reason === "idle" ? "login.html?reason=idle" : "login.html?logout=1";
        window.location.replace(targetUrl);
    }
}

window.logout = handleLogout;

document.addEventListener("click", (e) => {
    const target = e.target.closest("a, button, [data-logout], .logout-btn, .logout");
    if (!target) return;

    const href = (target.getAttribute("href") || "").toLowerCase();
    const text = (target.textContent || "").trim().toLowerCase();
    const isLogoutTrigger =
        target.matches(".logout-btn, .logout, [data-logout]") ||
        href.includes("login.html") ||
        text === "logout" ||
        text === "keluar";

    if (isLogoutTrigger) {
        handleLogout(e, "manual");
    }
});

if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
        navigator.serviceWorker.register("/sw.js").catch(() => {});
    });
}
