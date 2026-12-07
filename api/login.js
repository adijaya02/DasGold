import {
    verifyCredentials,
    createSessionToken,
    setSessionCookie
} from "./lib/auth.js";

async function fetchUsers() {
    const supabaseKey = process.env.SUPABASE_KEY;
    const supabaseUrl =
        process.env.SUPABASE_URL || "https://zasjkgrmcvigblpyqsff.supabase.co";

    if (!supabaseKey) {
        throw new Error("SUPABASE_KEY belum diatur di Vercel");
    }

    const res = await fetch(
        `${supabaseUrl}/rest/v1/user?select=id,user_name,password,role`,
        {
            headers: {
                apikey: supabaseKey,
                Authorization: `Bearer ${supabaseKey}`
            }
        }
    );

    const data = await res.json();
    if (!res.ok) {
        throw new Error(`Supabase error (${res.status}): ${JSON.stringify(data)}`);
    }

    return Array.isArray(data) ? data : [];
}

export default async function handler(req, res) {
    if (req.method !== "POST") {
        return res.status(405).json({
            success: false,
            message: "Method not allowed"
        });
    }

    try {
        const body =
            typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};

        const id = String(body.id || "").trim();
        const pin = String(body.pin ?? body.password ?? "").trim();

        if (!pin) {
            return res.status(400).json({
                success: false,
                message: "PIN wajib diisi"
            });
        }

        let authenticatedUser = null;

        if (id) {
            authenticatedUser = await verifyCredentials(id, pin);
        } else {
            const users = await fetchUsers();

            // 1. Cocokkan PIN langsung di memori tanpa loop jaringan berulang
            const directMatch = users.find(
                (row) => String(row.password || "") === pin
            );

            if (directMatch) {
                const identifier = directMatch.user_name || String(directMatch.id);
                authenticatedUser = await verifyCredentials(identifier, pin);
            } else {
                // 2. Cadangan jika password di database tersimpan dalam bentuk hash
                for (const row of users) {
                    const identifier = row.user_name || String(row.id);
                    if (!identifier) continue;
                    const matched = await verifyCredentials(identifier, pin);
                    if (matched) {
                        authenticatedUser = matched;
                        break;
                    }
                }
            }
        }

        if (!authenticatedUser) {
            return res.status(401).json({
                success: false,
                message: "PIN yang Anda masukkan salah!"
            });
        }

        const token = createSessionToken(authenticatedUser);
        setSessionCookie(res, token);

        return res.status(200).json({
            success: true,
            message: "Login berhasil",
            user: authenticatedUser
        });
    } catch (err) {
        console.error("LOGIN ERROR:", err);
        return res.status(500).json({
            success: false,
            message: err.message || "Terjadi kesalahan pada server"
        });
    }
}
