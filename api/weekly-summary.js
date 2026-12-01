import { getSessionUser } from "./lib/auth.js";

function formatRupiah(value, withPlus = false) {
    const num = Math.round(Number(value) || 0);
    if (num < 0) {
        return "-Rp " + Math.abs(num).toLocaleString("id-ID");
    }
    const prefix = withPlus && num > 0 ? "+Rp " : "Rp ";
    return prefix + num.toLocaleString("id-ID");
}

function formatGram(value) {
    return (Number(value) || 0).toFixed(4).replace(".", ",");
}

function formatPct(pct) {
    const num = Number(pct) || 0;
    const sign = num > 0 ? "+" : "";
    return `${sign}${num.toFixed(2).replace(".", ",")}%`;
}

function toDateOnly(raw) {
    if (!raw) return "";
    const str = String(raw).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
    const d = new Date(str);
    return isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

function formatTanggalIndo(dateStr) {
    if (!dateStr) return "-";
    const [y, m, d] = dateStr.split("-").map(Number);
    const dateObj = new Date(Date.UTC(y, m - 1, d));
    return dateObj.toLocaleDateString("id-ID", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC"
    });
}

async function fetchSupabase(supabaseUrl, supabaseKey, path) {
    const res = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
        headers: {
            apikey: supabaseKey,
            Authorization: `Bearer ${supabaseKey}`
        }
    });
    const data = await res.json();
    if (!res.ok) {
        throw new Error(`Supabase error (${res.status}): ${JSON.stringify(data)}`);
    }
    return Array.isArray(data) ? data : [];
}

export default async function handler(req, res) {
    if (req.method !== "GET" && req.method !== "POST") {
        return res.status(405).json({ success: false, message: "Method not allowed" });
    }

    if (process.env.CRON_SECRET) {
        const authHeader = req.headers.authorization || "";
        const isCron = authHeader === `Bearer ${process.env.CRON_SECRET}`;
        const user = getSessionUser(req);
        const isAdmin = user && user.role === "admin";

        if (!isCron && !isAdmin) {
            return res.status(401).json({ success: false, message: "Unauthorized" });
        }
    }

    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    const supabaseKey = process.env.SUPABASE_KEY;
    const supabaseUrl =
        process.env.SUPABASE_URL || "https://zasjkgrmcvigblpyqsff.supabase.co";

    if (!botToken || !chatId) {
        return res.status(500).json({
            success: false,
            message: "TELEGRAM_BOT_TOKEN atau TELEGRAM_CHAT_ID belum diatur di Vercel"
        });
    }

    if (!supabaseKey) {
        return res.status(500).json({
            success: false,
            message: "SUPABASE_KEY belum diatur di Vercel"
        });
    }

    try {
        const [hargaRows, asetRows, investasiRows] = await Promise.all([
            fetchSupabase(
                supabaseUrl,
                supabaseKey,
                "harga_emas?select=tanggal,harga_beli,harga_jual&order=tanggal.desc,id.desc&limit=30"
            ),
            fetchSupabase(
                supabaseUrl,
                supabaseKey,
                "data_aset?select=tanggal_aset,total_modal,total_aset,jumlah_uang_aplikasi,untung_rugi&order=tanggal_aset.desc,id.desc&limit=1"
            ),
            fetchSupabase(
                supabaseUrl,
                supabaseKey,
                "investasi?select=aset,biaya_pembelian,tanggal_beli&order=tanggal_beli.desc,id.desc&limit=50"
            )
        ]);

        if (hargaRows.length === 0 && asetRows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Belum ada data emas di database"
            });
        }

        const latestHarga = hargaRows[0] || {};
        const latestAset = asetRows[0] || {};

        const tglHarga = toDateOnly(latestHarga.tanggal);
        const tglAset = toDateOnly(latestAset.tanggal_aset);
        const latestDate = tglHarga >= tglAset ? tglHarga : tglAset;

        const hargaBeliNow = Number(latestHarga.harga_beli) || 0;
        const hargaJualNow = Number(latestHarga.harga_jual) || 0;
        const spreadNow = Math.max(0, hargaBeliNow - hargaJualNow);
        const spreadPct = hargaBeliNow > 0 ? (spreadNow / hargaBeliNow) * 100 : 0;

        // Pembanding harga 7 hari lalu dari tabel harga_emas
        const refDateObj = latestDate ? new Date(`${latestDate}T00:00:00Z`) : new Date();
        const sevenDaysAgoObj = new Date(refDateObj.getTime() - 7 * 24 * 60 * 60 * 1000);
        const sevenDaysAgoStr = sevenDaysAgoObj.toISOString().slice(0, 10);

        const prevWeekRow =
            hargaRows.find((r) => {
                const d = toDateOnly(r.tanggal);
                return d && d <= sevenDaysAgoStr;
            }) || hargaRows[hargaRows.length - 1] || latestHarga;

        const hargaBeliPrev = Number(prevWeekRow.harga_beli) || hargaBeliNow;
        const hargaJualPrev = Number(prevWeekRow.harga_jual) || hargaJualNow;

        const diffBeli = hargaBeliNow - hargaBeliPrev;
        const pctBeli = hargaBeliPrev > 0 ? (diffBeli / hargaBeliPrev) * 100 : 0;

        const diffJual = hargaJualNow - hargaJualPrev;
        const pctJual = hargaJualPrev > 0 ? (diffJual / hargaJualPrev) * 100 : 0;

        // Rekap portofolio dari tabel data_aset
        const totalAset = Number(latestAset.total_aset) || 0;
        const totalModal = Number(latestAset.total_modal) || 0;
        const nilaiAplikasi =
            latestAset.jumlah_uang_aplikasi !== null && latestAset.jumlah_uang_aplikasi !== undefined
                ? Number(latestAset.jumlah_uang_aplikasi)
                : Math.round(totalAset * 100 * hargaJualNow);
        const untungRugi =
            latestAset.untung_rugi !== null && latestAset.untung_rugi !== undefined
                ? Number(latestAset.untung_rugi)
                : nilaiAplikasi - totalModal;
        const roiPct = totalModal > 0 ? (untungRugi / totalModal) * 100 : 0;

        // Transaksi pembelian 7 hari terakhir dari tabel investasi
        const weeklyBuys = investasiRows.filter((r) => {
            const d = toDateOnly(r.tanggal_beli);
            return d && d > sevenDaysAgoStr;
        });

        const weeklyAddedGram = weeklyBuys.reduce(
            (sum, r) => sum + (Number(r.aset) || 0),
            0
        );
        const weeklyAddedBiaya = weeklyBuys.reduce(
            (sum, r) => sum + (Number(r.biaya_pembelian) || 0),
            0
        );

        const statusEmoji = untungRugi >= 0 ? "🟢" : "🔴";
        const beliTrendIcon = diffBeli >= 0 ? "📈" : "📉";
        const jualTrendIcon = diffJual >= 0 ? "📈" : "📉";
        const host = req.headers.host || "das-gold-black.vercel.app";

        const aktivitasText =
            weeklyBuys.length > 0
                ? `• Tambah Emas: <b>+${formatGram(weeklyAddedGram)} gr</b> (${weeklyBuys.length}x transaksi)\n• Dana Masuk: <b>${formatRupiah(weeklyAddedBiaya)}</b>`
                : `• Belum ada pembelian baru dalam 7 hari terakhir.`;

        const message = [
            `📊 <b>RINGKASAN MINGGUAN GOLDDASH</b>`,
            `<i>Update per ${formatTanggalIndo(latestDate)}</i>`,
            ``,
            `💰 <b>Harga Emas (/ 0,01 gr)</b>`,
            `• Harga Beli: <b>${formatRupiah(hargaBeliNow)}</b>`,
            `  ${beliTrendIcon} 7 hari: ${formatRupiah(diffBeli, true)} (${formatPct(pctBeli)})`,
            `• Harga Jual: <b>${formatRupiah(hargaJualNow)}</b>`,
            `  ${jualTrendIcon} 7 hari: ${formatRupiah(diffJual, true)} (${formatPct(pctJual)})`,
            `• Spread: ${formatRupiah(spreadNow)} (${spreadPct.toFixed(2).replace(".", ",")}%)`,
            ``,
            `🏦 <b>Ringkasan Portofolio</b>`,
            `• Total Emas: <b>${formatGram(totalAset)} gr</b>`,
            `• Total Modal: <b>${formatRupiah(totalModal)}</b>`,
            `• Nilai Aset: <b>${formatRupiah(nilaiAplikasi)}</b>`,
            `• Untung / Rugi: ${statusEmoji} <b>${formatRupiah(untungRugi, true)} (${formatPct(roiPct)})</b>`,
            ``,
            `🛒 <b>Aktivitas 7 Hari Terakhir</b>`,
            aktivitasText,
            ``,
            `🔗 <a href="https://${host}/dashboard.html">Buka Dashboard GoldDash</a>`
        ].join("\n");

        const tgRes = await fetch(
            `https://api.telegram.org/bot${botToken}/sendMessage`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    chat_id: chatId,
                    text: message,
                    parse_mode: "HTML",
                    disable_web_page_preview: true
                })
            }
        );

        const tgData = await tgRes.json();
        if (!tgRes.ok || !tgData.ok) {
            throw new Error(
                `Telegram API error: ${tgData.description || JSON.stringify(tgData)}`
            );
        }

        return res.status(200).json({
            success: true,
            message: "Notifikasi ringkasan mingguan berhasil dikirim ke Telegram"
        });
    } catch (err) {
        console.error("WEEKLY SUMMARY ERROR:", err);
        return res.status(500).json({
            success: false,
            message: err.message || "Gagal mengirim ringkasan mingguan"
        });
    }
}
