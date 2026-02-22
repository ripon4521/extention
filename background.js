// Configuration
const API_BASE_URL = "http://localhost:8080"; // Update for production
let activeHeartbeats = new Map(); // Store active intervals

// --- Cookie Management ---

// Function to process platform data and safely set cookies
async function processPlatformData(data, sendResponse) {
    try {
        const { domain, redirect, cookies } = data;

        // Clean domain strings and filter unsupported cookie props
        const cookiePromises = cookies.map((cookie) => {
            const baseDomain = (cookie.domain || domain || "").replace(/^\./, "");
            const cookieUrl = `https://${baseDomain}${cookie.path || "/"}`;

            const cookieDetails = {
                url: cookieUrl,
                name: cookie.name,
                value: String(cookie.value || ""),
                path: cookie.path || "/",
                secure: cookie.secure !== undefined ? cookie.secure : true,
                httpOnly: cookie.httpOnly || false,
                sameSite: cookie.sameSite || "no_restriction",
            };

            // Only append optional properties if they validly exist
            if (cookie.domain) cookieDetails.domain = cookie.domain;
            if (cookie.expirationDate) cookieDetails.expirationDate = cookie.expirationDate;

            return chrome.cookies.set(cookieDetails).catch((err) => {
                console.warn(`[MasterTools] Skipped invalid cookie ${cookie.name}:`, err);
                return null;
            });
        });

        // Await all cookie injection promises 
        await Promise.all(cookiePromises);

        // Open domain in a new tab smoothly
        chrome.tabs.create({ url: redirect || `https://${domain}` });

        sendResponse({ success: true });
    } catch (error) {
        console.error("[MasterTools] Failed processing platform data:", error);
        sendResponse({ success: false, error: error.message });
    }
}

// Clear all cookies for a specific domain
async function clearCookiesForDomain(domain) {
    return new Promise((resolve) => {
        const baseDomain = domain.replace(/^www\./, "").replace(/^\./, "");

        chrome.cookies.getAll({}, function (cookies) {
            const relevantCookies = cookies.filter((c) => c.domain.includes(baseDomain));
            let clearedCount = 0;

            if (relevantCookies.length === 0) {
                return resolve(true);
            }

            relevantCookies.forEach((cookie) => {
                const url = "http" + (cookie.secure ? "s" : "") + "://" + cookie.domain + cookie.path;
                chrome.cookies.remove({ url: url, name: cookie.name }, () => {
                    clearedCount++;
                    if (clearedCount === relevantCookies.length) resolve(true);
                });
            });
        });
    });
}

// --- Heartbeat Management ---

// Send a heartbeat ping to the backend API
async function sendHeartbeat(slotId, token) {
    try {
        const response = await fetch(`${API_BASE_URL}/slots/${slotId}/heartbeat`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
            },
        });

        const data = await response.json();
        return { success: response.ok, status: data.status, message: data.message };
    } catch (error) {
        return { success: false, error: error.message };
    }
}

// Start tracking a slot to send heartbeats every 2 minutes
function startHeartbeat(slotId, token, domain) {
    if (activeHeartbeats.has(slotId)) {
        clearInterval(activeHeartbeats.get(slotId).interval);
    }

    // Ping immediately
    sendHeartbeat(slotId, token);

    // Keep pinging every 2 minutes (120000ms)
    const interval = setInterval(async () => {
        const result = await sendHeartbeat(slotId, token);
        
        // If slot is no longer active on Backend, kill it and clear cookies
        if (!result.success || result.status !== "active") {
            stopHeartbeat(slotId);
            if (domain) clearCookiesForDomain(domain);
        }
    }, 120000);

    activeHeartbeats.set(slotId, { interval, domain, token });
}

function stopHeartbeat(slotId) {
    if (activeHeartbeats.has(slotId)) {
        clearInterval(activeHeartbeats.get(slotId).interval);
        activeHeartbeats.delete(slotId);
    }
}

// --- Listeners --- 

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // 1. Handle Cookie Injections from the React Frontend
    if (message.type === "ACCESS") {
        const { cookies, domain, redirectUrl } = message.payload;
        
        if (cookies && cookies.length > 0) {
            processPlatformData({ domain, redirect: redirectUrl, cookies }, sendResponse);
        } else {
            sendResponse({ success: false, error: "Empty cookie payload received." });
        }
        return true; 
    }

    // 2. Handle Starting Heartbeats directly from Frontend after success
    if (message.type === "START_HEARTBEAT") {
        const { slotId, token, domain } = message.payload;
        if (slotId && token) {
            startHeartbeat(slotId, token, domain);
            sendResponse({ success: true });
        } else {
            sendResponse({ success: false, error: "Missing Slot ID or Token" });
        }
        return true;
    }

    // 3. Handle Instance slot deletion/release
    if (message.type === "SLOT_RELEASED" || message.type === "SLOT_DELETED") {
        const { slotId, domain } = message.payload;
        stopHeartbeat(slotId);
        if (domain) clearCookiesForDomain(domain);
        sendResponse({ success: true });
        return true;
    }
});