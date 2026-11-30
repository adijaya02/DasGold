import { requireAdmin } from "./lib/auth.js";

const TABLE_NAME = process.env.SUPABASE_ASET_TABLE || "data_aset";

function getSupabaseConfig() {
    const supabaseUrl =
        process.env.SUPABASE_URL || "https://zasjkgrmcvigblpyqsff.supabase.co";
    const supabaseKey = process.env.SUPABASE_KEY;

    if (!supabaseKey) {
        throw new Error("Environment variable SUPABASE_KEY belum diatur");
    }

    return {
        supabaseUrl,
        headers: {
            apikey: supabaseKey,
            Authorization: `Bearer ${supabaseKey}`,
            "Content-Type": "application/json"
        }
    };
}

function toDateOnly(raw) {
    if (!raw) return "";
    const str = String(raw).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
        return str.slice(0, 10);
    }
    const d = new Date(str);
    if (isNaN(d.getTime())) return "";
    return d.toISOString().slice(0, 10);
}

async function fetchAllAset(supabaseUrl, headers) {
    const url = `${supabaseUrl}/rest/v1/${TABLE_NAME}?select=*&order=tanggal_aset.asc,id.asc`;
    const res = await fetch(url, { headers });
    const data = await res.json();

    if (!res.ok) {
        throw new Error(`Gagal mengambil data aset (${res.status}): ${JSON.stringify(data)}`);
    }

    return Array.isArray(data) ? data : [];
}

async function lookupHistoryPrices(supabaseUrl, headers, dateStr) {
    const url = `${supabaseUrl}/rest/v1/history?tanggal=eq.${encodeURIComponent(dateStr)}&select=harga_beli,harga_jual&limit=1`;
    const res = await fetch(url, { headers });
    if (!res.ok) return null;

    const rows = await res.json();
    if (Array.isArray(rows) && rows.length > 0) {
        return {
            harga_beli: Number(rows[0].harga_beli) || 0,
            harga_jual: Number(rows[0].harga_jual) || 0
        };
    }
    return null;
}

async function recalculateAllAset(supabaseUrl, headers) {
    const rows = await fetchAllAset(supabaseUrl, headers);

    let runningModal = 0;
    let runningAset = 0;

    for (const row of rows) {
        const biaya = Number(row.biaya_pembelian) || 0;
        const gram = Number(row.aset) || 0;
        const hargaJual = Number(row.harga_jual) || 0;

        runningModal = Math.round(runningModal + biaya);
        runningAset = Number((runningAset + gram).toFixed(4));

        const jumlahUang = Math.round(runningAset * 100 * hargaJual);
        const untungRugi = jumlahUang - runningModal;

        const changed =
            Math.round(Number(row.total_modal) || 0) !== runningModal ||
            Number((Number(row.total_aset) || 0).toFixed(4)) !== runningAset ||
            Math.round(Number(row.jumlah_uang_aplikasi) || 0) !== jumlahUang ||
            Math.round(Number(row.untung_rugi) || 0) !== untungRugi;

        if (changed && row.id !== undefined && row.id !== null) {
            const patchUrl = `${supabaseUrl}/rest/v1/${TABLE_NAME}?id=eq.${encodeURIComponent(row.id)}`;
            const patchRes = await fetch(patchUrl, {
                method: "PATCH",
                headers,
                body: JSON.stringify({
                    total_modal: runningModal,
                    total_aset: runningAset,
                    jumlah_uang_aplikasi: jumlahUang,
                    untung_rugi: untungRugi
                })
            });

            if (!patchRes.ok) {
                const errText = await patchRes.text();
                throw new Error(`Gagal menghitung ulang baris #${row.id}: ${errText}`);
            }
        }
    }
}

export default async function handler(req, res) {
    const adminUser = requireAdmin(req, res);
    if (!adminUser) return;

    if (req.method !== "PUT" && req.method !== "DELETE") {
        return res.status(405).json({
            success: false,
            message: "Method not allowed"
        });
    }

    try {
        const { supabaseUrl, headers } = getSupabaseConfig();
        const body =
            typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};

        const allRows = await fetchAllAset(supabaseUrl, headers);

        /* =====================================================
           EDIT TRANSAKSI (PUT)
        ===================================================== */
        if (req.method === "PUT") {
            const id = body.id;
            const oldDateInput = toDateOnly(body.old_tanggal_aset);
            const newDate = toDateOnly(body.tanggal_aset);
            const hargaBeli = Number(body.harga_beli) || 0;
            const biayaPembelian = Math.round(Number(body.biaya_pembelian) || 0);
            const aset = Number((Number(body.aset) || 0).toFixed(4));

            if (!newDate || hargaBeli <= 0 || biayaPembelian <= 0 || aset <= 0) {
                return res.status(400).json({
                    success: false,
                    message: "Tanggal, harga beli, berat emas, dan biaya pembelian harus valid."
                });
            }

            const targetRow =
                id !== undefined && id !== null && id !== ""
                    ? allRows.find((r) => String(r.id) === String(id))
                    : allRows.find((r) => toDateOnly(r.tanggal_aset) === oldDateInput);

            if (!targetRow) {
                return res.status(404).json({
                    success: false,
                    message: "Data transaksi yang akan diubah tidak ditemukan."
                });
            }

            const oldDate = toDateOnly(targetRow.tanggal_aset);

            if (oldDate === newDate) {
                const patchUrl = `${supabaseUrl}/rest/v1/${TABLE_NAME}?id=eq.${encodeURIComponent(targetRow.id)}`;
                const patchRes = await fetch(patchUrl, {
                    method: "PATCH",
                    headers,
                    body: JSON.stringify({
                        harga_beli: hargaBeli,
                        biaya_pembelian: biayaPembelian,
                        aset: aset
                    })
                });

                if (!patchRes.ok) {
                    throw new Error(`Gagal memperbarui transaksi: ${await patchRes.text()}`);
                }
            } else {
                const sameOldDateRows = allRows.filter(
                    (r) => toDateOnly(r.tanggal_aset) === oldDate
                );
                const emptyNewDateRow = allRows.find(
                    (r) =>
                        String(r.id) !== String(targetRow.id) &&
                        toDateOnly(r.tanggal_aset) === newDate &&
                        (Number(r.aset) || 0) === 0 &&
                        (Number(r.biaya_pembelian) || 0) === 0
                );

                const histPrice = await lookupHistoryPrices(supabaseUrl, headers, newDate);
                const existingNewDateAny = allRows.find(
                    (r) => toDateOnly(r.tanggal_aset) === newDate
                );
                const resolvedHargaJual =
                    (existingNewDateAny && Number(existingNewDateAny.harga_jual)) ||
                    (histPrice && histPrice.harga_jual) ||
                    Number(targetRow.harga_jual) ||
                    0;

                // Bersihkan tanggal lama (pertahankan jika merupakan baris pantauan harga harian)
                if (sameOldDateRows.length === 1 && (Number(targetRow.harga_jual) || 0) > 0) {
                    const resetOldUrl = `${supabaseUrl}/rest/v1/${TABLE_NAME}?id=eq.${encodeURIComponent(targetRow.id)}`;
                    const resetOldRes = await fetch(resetOldUrl, {
                        method: "PATCH",
                        headers,
                        body: JSON.stringify({
                            biaya_pembelian: 0,
                            aset: 0
                        })
                    });
                    if (!resetOldRes.ok) {
                        throw new Error(`Gagal membersihkan tanggal lama: ${await resetOldRes.text()}`);
                    }
                } else {
                    const delOldUrl = `${supabaseUrl}/rest/v1/${TABLE_NAME}?id=eq.${encodeURIComponent(targetRow.id)}`;
                    const delOldRes = await fetch(delOldUrl, {
                        method: "DELETE",
                        headers
                    });
                    if (!delOldRes.ok) {
                        throw new Error(`Gagal memindahkan transaksi lama: ${await delOldRes.text()}`);
                    }
                }

                // Masukkan transaksi ke tanggal baru
                if (emptyNewDateRow) {
                    const mergeNewUrl = `${supabaseUrl}/rest/v1/${TABLE_NAME}?id=eq.${encodeURIComponent(emptyNewDateRow.id)}`;
                    const mergeNewRes = await fetch(mergeNewUrl, {
                        method: "PATCH",
                        headers,
                        body: JSON.stringify({
                            harga_beli: hargaBeli,
                            biaya_pembelian: biayaPembelian,
                            aset: aset
                        })
                    });
                    if (!mergeNewRes.ok) {
                        throw new Error(`Gagal menyimpan ke tanggal baru: ${await mergeNewRes.text()}`);
                    }
                } else {
                    const insertUrl = `${supabaseUrl}/rest/v1/${TABLE_NAME}`;
                    const insertRes = await fetch(insertUrl, {
                        method: "POST",
                        headers,
                        body: JSON.stringify({
                            tanggal_aset: newDate,
                            harga_beli: hargaBeli,
                            biaya_pembelian: biayaPembelian,
                            total_modal: 0,
                            aset: aset,
                            total_aset: 0,
                            harga_jual: resolvedHargaJual,
                            jumlah_uang_aplikasi: 0,
                            untung_rugi: 0
                        })
                    });
                    if (!insertRes.ok) {
                        throw new Error(`Gagal membuat catatan tanggal baru: ${await insertRes.text()}`);
                    }
                }
            }

            await recalculateAllAset(supabaseUrl, headers);

            return res.status(200).json({
                success: true,
                message: "Transaksi berhasil diperbarui dan saldo aset telah dihitung ulang."
            });
        }

        /* =====================================================
           HAPUS TRANSAKSI (DELETE)
        ===================================================== */
        if (req.method === "DELETE") {
            const id = req.query?.id ?? body.id;
            const dateParam = toDateOnly(req.query?.tanggal_aset || body.tanggal_aset);

            const targetRow =
                id !== undefined && id !== null && id !== ""
                    ? allRows.find((r) => String(r.id) === String(id))
                    : allRows.find((r) => toDateOnly(r.tanggal_aset) === dateParam);

            if (!targetRow) {
                return res.status(404).json({
                    success: false,
                    message: "Data transaksi yang akan dihapus tidak ditemukan."
                });
            }

            const rowDate = toDateOnly(targetRow.tanggal_aset);
            const sameDateRows = allRows.filter(
                (r) => toDateOnly(r.tanggal_aset) === rowDate
            );

            // Jika baris tunggal harian punya harga jual, nolkan pembeliannya agar riwayat harga harian tetap utuh
            if (sameDateRows.length === 1 && (Number(targetRow.harga_jual) || 0) > 0) {
                const patchUrl = `${supabaseUrl}/rest/v1/${TABLE_NAME}?id=eq.${encodeURIComponent(targetRow.id)}`;
                const patchRes = await fetch(patchUrl, {
                    method: "PATCH",
                    headers,
                    body: JSON.stringify({
                        biaya_pembelian: 0,
                        aset: 0
                    })
                });
                if (!patchRes.ok) {
                    throw new Error(`Gagal menghapus transaksi: ${await patchRes.text()}`);
                }
            } else {
                const delUrl = `${supabaseUrl}/rest/v1/${TABLE_NAME}?id=eq.${encodeURIComponent(targetRow.id)}`;
                const delRes = await fetch(delUrl, {
                    method: "DELETE",
                    headers
                });
                if (!delRes.ok) {
                    throw new Error(`Gagal menghapus baris transaksi: ${await delRes.text()}`);
                }
            }

            await recalculateAllAset(supabaseUrl, headers);

            return res.status(200).json({
                success: true,
                message: "Transaksi pembelian berhasil dihapus dan total aset telah diperbarui."
            });
        }
    } catch (err) {
        console.error("TRANSAKSI EMAS ERROR:", err);
        return res.status(500).json({
            success: false,
            message: err.message || "Terjadi kesalahan pada server"
        });
    }
}
