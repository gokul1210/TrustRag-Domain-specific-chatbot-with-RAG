"""TrustRAG knowledge base management, ChromaDB storage, structure-aware chunking, and background indexing."""
import os, re, threading, uuid
import numpy as np
import core

_CHROMA_LOCK = threading.Lock()
_CHROMA_CLIENTS = {}
_BG_THREADS = {}

def chroma_dir() -> str:
    if getattr(core, "CHROMA_DIR", None):
        return os.path.abspath(core.CHROMA_DIR)
    env_dir = os.getenv("TRUSTRAG_CHROMA_DIR", "").strip()
    if env_dir:
        return os.path.abspath(env_dir)
    data_dir = os.getenv("TRUSTRAG_DATA_DIR", "").strip()
    if data_dir and not os.getenv("TRUSTRAG_DB", "").strip():
        return os.path.abspath(os.path.join(data_dir, "trustrag_chroma"))
    base, _ = os.path.splitext(os.path.abspath(core.DB))
    return f"{base}_chroma"

def _client():
    import chromadb
    path = chroma_dir()
    os.makedirs(path, exist_ok=True)
    with _CHROMA_LOCK:
        client = _CHROMA_CLIENTS.get(path)
        if client is None:
            client = chromadb.PersistentClient(path=path)
            _CHROMA_CLIENTS[path] = client
        return client

def _model_slug(model_name: str | None) -> str:
    clean = re.sub(r"[^a-z0-9]+", "_", (model_name or core.EMBED_MODEL or "embed").lower()).strip("_")
    return clean or "embed"

def _col_name(uid: int, kb_id: int, model: str | None = None, version: int = 2) -> str:
    if model is None and version == 1:
        return f"kb_{int(uid)}_{int(kb_id)}"
    return f"kb_{int(uid)}_{int(kb_id)}_{_model_slug(model or core.EMBED_MODEL)}_v{int(version)}"

def _active_col_name(uid: int, kb_id: int, model: str | None = None) -> str:
    target_model = model or core.EMBED_MODEL
    rows = core.run(
        "SELECT embed_model, chroma_collection FROM knowledge_bases WHERE id=? AND uid=?",
        (kb_id, uid),
    )
    if rows and rows[0][1] and (rows[0][0] or "") == target_model:
        return rows[0][1]
    return _col_name(uid, kb_id, model=target_model, version=2)

def _get_collection(uid: int, kb_id: int, model: str | None = None, name: str | None = None):
    target_model = model or core.EMBED_MODEL
    col_name = name or _active_col_name(uid, kb_id, model=target_model)
    return _client().get_or_create_collection(
        name=col_name,
        metadata={
            "hnsw:space": "cosine",
            "uid": int(uid),
            "kb_id": int(kb_id),
            "embed_model": target_model,
            "collection_version": 2,
        },
    )

def _delete_collection(uid: int, kb_id: int, name: str | None = None):
    targets = [name] if name else [
        c.name for c in _client().list_collections()
        if c.name == f"kb_{int(uid)}_{int(kb_id)}" or c.name.startswith(f"kb_{int(uid)}_{int(kb_id)}_")
    ]
    for target in targets:
        try:
            _client().delete_collection(name=target)
        except Exception:
            pass

def list_kb_collections(uid: int, kb_id: int) -> list[dict]:
    if not get_kb(uid, kb_id):
        return []
    prefix = f"kb_{int(uid)}_{int(kb_id)}"
    active = _active_col_name(uid, kb_id)
    out = []
    for col in _client().list_collections():
        if col.name == prefix or col.name.startswith(prefix + "_"):
            try:
                cnt = col.count()
            except Exception:
                cnt = 0
            meta = col.metadata or {}
            out.append({
                "name": col.name,
                "count": cnt,
                "embed_model": meta.get("embed_model", "legacy"),
                "version": meta.get("collection_version", 1),
                "active": col.name == active,
            })
    return sorted(out, key=lambda x: (not x["active"], x["name"]))

# ---------- Knowledge base CRUD ----------
def ensure_default_kb(uid: int) -> int:
    rows = core.run("SELECT id FROM knowledge_bases WHERE uid=? ORDER BY id LIMIT 1", (uid,))
    if rows:
        return rows[0][0]
    try:
        return core.run(
            "INSERT INTO knowledge_bases(uid,name,description,chunk_size,chunk_overlap,embed_model) VALUES(?,?,?,?,?,?)",
            (uid, "Default", "Default knowledge base", 180, 40, core.EMBED_MODEL),
        )
    except Exception:
        rows = core.run("SELECT id FROM knowledge_bases WHERE uid=? ORDER BY id LIMIT 1", (uid,))
        return rows[0][0]

def get_kb(uid: int, kb_id: int) -> dict | None:
    rows = core.run(
        "SELECT id,uid,name,description,chunk_size,chunk_overlap,embed_model,chroma_collection,created_at FROM knowledge_bases WHERE id=? AND uid=?",
        (kb_id, uid),
    )
    if not rows:
        return None
    r = rows[0]
    model = r[6] or core.EMBED_MODEL
    return {
        "id": r[0], "uid": r[1], "name": r[2], "description": r[3] or "",
        "chunk_size": r[4] or 180, "chunk_overlap": r[5] if r[5] is not None else 40,
        "embed_model": model, "chroma_collection": r[7] or _col_name(uid, r[0], model=model),
        "created_at": r[8],
    }

def list_kbs(uid: int) -> list[dict]:
    ensure_default_kb(uid)
    rows = core.run(
        """SELECT kb.id, kb.name, kb.description, kb.chunk_size, kb.chunk_overlap, kb.embed_model, kb.chroma_collection, kb.created_at,
                  COUNT(DISTINCT d.filename) AS doc_count,
                  COALESCE((SELECT COUNT(*) FROM chunks c WHERE c.uid=kb.uid AND c.kb_id=kb.id), 0) AS chunk_count
           FROM knowledge_bases kb
           LEFT JOIN documents d ON d.kb_id=kb.id AND d.uid=kb.uid AND d.status='ready'
           WHERE kb.uid=?
           GROUP BY kb.id
           ORDER BY kb.id""",
        (uid,),
    )
    return [
        {
            "id": r[0], "name": r[1], "description": r[2] or "",
            "chunk_size": r[3] or 180, "chunk_overlap": r[4] if r[4] is not None else 40,
            "embed_model": r[5] or core.EMBED_MODEL,
            "chroma_collection": r[6] or _col_name(uid, r[0], model=r[5] or core.EMBED_MODEL),
            "created_at": r[7], "doc_count": r[8], "chunk_count": r[9],
        }
        for r in rows
    ]

def create_kb(uid: int, name: str, description: str = "", chunk_size: int = 180, chunk_overlap: int = 40) -> dict:
    clean = (name or "").strip()
    if not clean:
        raise ValueError("Knowledge base name is required.")
    if chunk_size < 30 or chunk_size > 2000:
        raise ValueError("Chunk size must be between 30 and 2000 words.")
    if chunk_overlap < 0 or chunk_overlap >= chunk_size:
        raise ValueError("Chunk overlap must satisfy 0 <= overlap < chunk_size.")
    kb_id = core.run(
        "INSERT INTO knowledge_bases(uid,name,description,chunk_size,chunk_overlap,embed_model) VALUES(?,?,?,?,?,?)",
        (uid, clean, (description or "").strip(), int(chunk_size), int(chunk_overlap), core.EMBED_MODEL),
    )
    return get_kb(uid, kb_id)

def update_kb(uid: int, kb_id: int, name: str | None = None, description: str | None = None,
              chunk_size: int | None = None, chunk_overlap: int | None = None) -> dict:
    existing = get_kb(uid, kb_id)
    if not existing:
        raise ValueError("Knowledge base not found.")
    new_name = (name if name is not None else existing["name"]).strip()
    if not new_name:
        raise ValueError("Knowledge base name cannot be empty.")
    new_desc = (description if description is not None else existing["description"]).strip()
    new_size = int(chunk_size if chunk_size is not None else existing["chunk_size"])
    new_overlap = int(chunk_overlap if chunk_overlap is not None else existing["chunk_overlap"])
    if new_size < 30 or new_size > 2000:
        raise ValueError("Chunk size must be between 30 and 2000 words.")
    if new_overlap < 0 or new_overlap >= new_size:
        raise ValueError("Chunk overlap must satisfy 0 <= overlap < chunk_size.")
    core.run(
        "UPDATE knowledge_bases SET name=?, description=?, chunk_size=?, chunk_overlap=? WHERE id=? AND uid=?",
        (new_name, new_desc, new_size, new_overlap, kb_id, uid),
    )
    return get_kb(uid, kb_id)

def delete_kb(uid: int, kb_id: int) -> bool:
    if not get_kb(uid, kb_id):
        return False
    con = core.db()
    try:
        with con:
            con.execute("DELETE FROM chunks WHERE uid=? AND kb_id=?", (uid, kb_id))
            con.execute("DELETE FROM document_pages WHERE uid=? AND kb_id=?", (uid, kb_id))
            con.execute("DELETE FROM documents WHERE uid=? AND kb_id=?", (uid, kb_id))
            con.execute("DELETE FROM indexing_jobs WHERE uid=? AND kb_id=?", (uid, kb_id))
            con.execute("DELETE FROM knowledge_bases WHERE id=? AND uid=?", (kb_id, uid))
    finally:
        con.close()
    _delete_collection(uid, kb_id)
    return True

# ---------- Structure-aware chunking ----------
_HEADING_RE = re.compile(
    r"^(?:#{1,6}\s+.+|(?:\d+(?:\.\d+)*\.?\s+[A-Z][^\n]{2,80})|(?:[A-Z][A-Z0-9\s,&-]{3,60}))$"
)

def _split_blocks(text: str) -> list[tuple[str | None, str]]:
    """Split text into (heading, block_text) preserving code fences, tables, and headings."""
    lines = (text or "").replace("\r\n", "\n").split("\n")
    blocks = []
    cur_heading = None
    buf = []
    in_code = False

    def _flush():
        nonlocal buf
        joined = "\n".join(buf).strip()
        if joined:
            blocks.append((cur_heading, joined))
        buf = []

    for line in lines:
        stripped = line.strip()
        if stripped.startswith("```"):
            if in_code:
                buf.append(line)
                in_code = False
                _flush()
            else:
                _flush()
                in_code = True
                buf.append(line)
            continue
        if in_code:
            buf.append(line)
            continue
        if not stripped:
            _flush()
            continue
        if _HEADING_RE.match(stripped) and not stripped.endswith(".") and "|" not in stripped:
            _flush()
            cur_heading = stripped.lstrip("#").strip()
            buf.append(stripped)
            continue
        buf.append(line)
    _flush()
    return blocks

def _split_oversized_block(block: str, size: int, overlap: int) -> list[str]:
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", block) if s.strip()]
    out = []
    cur_words = []
    for sent in sentences:
        sw = sent.split()
        if len(sw) > size:
            if cur_words:
                out.append(" ".join(cur_words))
                cur_words = cur_words[-overlap:] if overlap else []
            step = max(1, size - overlap)
            for i in range(0, len(sw), step):
                out.append(" ".join(sw[i:i + size]))
            cur_words = sw[-overlap:] if overlap else []
            continue
        if cur_words and len(cur_words) + len(sw) > size:
            out.append(" ".join(cur_words))
            cur_words = cur_words[-overlap:] if overlap else []
        cur_words.extend(sw)
    if cur_words:
        out.append(" ".join(cur_words))
    return out

def structure_chunk(pages_or_text, size: int = 180, overlap: int = 40) -> list[dict]:
    """Chunk extracted text along headings, paragraphs, tables, and code blocks."""
    if size <= 0:
        raise ValueError("Chunk size must be positive.")
    if overlap < 0 or overlap >= size:
        raise ValueError("Chunk overlap must satisfy 0 <= overlap < size.")
    if isinstance(pages_or_text, str):
        pages = [(None, pages_or_text)]
    else:
        pages = list(pages_or_text)

    chunks_out = []
    idx = 0
    for page, text in pages:
        blocks = _split_blocks(text)
        if not blocks:
            continue
        cur_blocks = []
        cur_words = 0
        cur_heading = None

        def _emit(parts, heading):
            nonlocal idx
            body = "\n\n".join(parts).strip()
            if not body:
                return
            chunks_out.append({
                "chunk_index": idx,
                "page": page,
                "heading": heading,
                "text": body,
                "char_count": len(body),
            })
            idx += 1

        for heading, block in blocks:
            bw = len(block.split())
            if bw > size:
                if cur_blocks:
                    _emit(cur_blocks, cur_heading)
                    cur_blocks, cur_words = [], 0
                for sub in _split_oversized_block(block, size, overlap):
                    _emit([sub], heading or cur_heading)
                cur_heading = heading or cur_heading
                continue

            heading_changed = heading and cur_heading and heading != cur_heading and cur_words >= max(30, size // 3)
            if cur_blocks and (cur_words + bw > size or heading_changed):
                last_block = cur_blocks[-1]
                _emit(cur_blocks, cur_heading)
                if overlap > 0 and not heading_changed and not last_block.lstrip().startswith("```"):
                    tail = " ".join(last_block.split()[-overlap:])
                    cur_blocks = [tail, block] if tail else [block]
                    cur_words = len(tail.split()) + bw if tail else bw
                else:
                    cur_blocks = [block]
                    cur_words = bw
                cur_heading = heading or cur_heading
            else:
                if not cur_heading and heading:
                    cur_heading = heading
                elif heading:
                    cur_heading = heading
                cur_blocks.append(block)
                cur_words += bw
        if cur_blocks:
            _emit(cur_blocks, cur_heading)
    return chunks_out

# ---------- ChromaDB synchronization & migration ----------
def sync_legacy_chunks_to_chroma(uid: int, kb_id: int | None = None, model: str | None = None):
    """Sync SQLite chunks matching target model into the versioned ChromaDB collection (never mixes models)."""
    target_model = model or core.EMBED_MODEL
    kb_ids = [kb_id] if kb_id is not None else [r[0] for r in core.run("SELECT id FROM knowledge_bases WHERE uid=?", (uid,))]
    for kid in kb_ids:
        rows = core.run(
            "SELECT id,doc,page,text,vec,model,chunk_index,heading FROM chunks WHERE uid=? AND kb_id=? AND model=? ORDER BY id",
            (uid, kid, target_model),
        )
        if not rows:
            continue
        col = _get_collection(uid, kid, model=target_model)
        try:
            existing_count = col.count()
        except Exception:
            existing_count = 0
        if existing_count >= len(rows):
            continue
        ids, embs, docs, metas = [], [], [], []
        for cid, doc, page, text, vec_blob, row_model, cidx, heading in rows:
            if not vec_blob:
                continue
            v = np.frombuffer(vec_blob, dtype=np.float32)
            ids.append(str(cid))
            embs.append(v.tolist())
            docs.append(text)
            metas.append({
                "uid": int(uid),
                "kb_id": int(kid),
                "doc": doc,
                "page": int(page) if page is not None else -1,
                "chunk_index": int(cidx) if cidx is not None else 0,
                "heading": heading or "",
                "model": row_model or target_model,
                "embed_dim": int(v.shape[0]),
            })
        if ids:
            for i in range(0, len(ids), 100):
                col.upsert(
                    ids=ids[i:i + 100],
                    embeddings=embs[i:i + 100],
                    documents=docs[i:i + 100],
                    metadatas=metas[i:i + 100],
                )

def query_chroma(uid: int, kb_ids: list[int], query_vec: np.ndarray, n_results: int = 20, model: str | None = None) -> dict[int, float]:
    """Return {sqlite_chunk_id: cosine_similarity} across the user's versioned KB collections."""
    target_model = model or core.EMBED_MODEL
    sims_by_id = {}
    q_list = query_vec.astype(np.float32).tolist()
    for kid in kb_ids:
        sync_legacy_chunks_to_chroma(uid, kid, model=target_model)
        col = _get_collection(uid, kid, model=target_model)
        count = col.count()
        if count <= 0:
            continue
        res = col.query(
            query_embeddings=[q_list],
            n_results=min(n_results, count),
            where={"uid": int(uid)},
            include=["distances"],
        )
        got_ids = (res.get("ids") or [[]])[0]
        got_dists = (res.get("distances") or [[]])[0]
        for cid_str, dist in zip(got_ids, got_dists):
            try:
                cid = int(cid_str)
                sims_by_id[cid] = max(-1.0, min(1.0, 1.0 - float(dist)))
            except (TypeError, ValueError):
                continue
    return sims_by_id

# ---------- Indexing, preview, chunk viewer, and background jobs ----------
def _update_job(job_id: str, **fields):
    if not job_id or not fields:
        return
    cols = ", ".join(f"{k}=?" for k in fields)
    vals = list(fields.values()) + [job_id]
    core.run(f"UPDATE indexing_jobs SET {cols}, updated_at=CURRENT_TIMESTAMP WHERE id=?", tuple(vals))

def index_document(
    uid: int,
    filename: str,
    data: bytes,
    kb_id: int | None = None,
    chunk_size: int | None = None,
    chunk_overlap: int | None = None,
    job_id: str | None = None,
) -> int:
    kid = kb_id if kb_id is not None else ensure_default_kb(uid)
    kb_info = get_kb(uid, kid)
    if not kb_info:
        raise ValueError("Knowledge base not found.")
    c_size = int(chunk_size if chunk_size is not None else kb_info["chunk_size"])
    c_overlap = int(chunk_overlap if chunk_overlap is not None else kb_info["chunk_overlap"])
    ext = filename.lower().rsplit(".", 1)[-1] if "." in filename else ""

    try:
        if job_id:
            _update_job(job_id, status="processing", stage="Extracting text", progress=0.15)
        pages = core.extract(filename, data)
        if job_id:
            _update_job(job_id, stage="Chunking document", progress=0.30)
        parts = structure_chunk(pages, size=c_size, overlap=c_overlap)
        if not parts:
            if job_id:
                _update_job(job_id, status="failed", stage="No readable text", progress=1.0,
                            error="No readable text extracted.")
            core.run(
                """INSERT INTO documents(uid,kb_id,filename,mime_type,file_size,page_count,chunk_count,status,progress,error,preview_text)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?)
                   ON CONFLICT(uid,kb_id,filename) DO UPDATE SET
                   status='failed', progress=1.0, error=excluded.error, updated_at=CURRENT_TIMESTAMP""",
                (uid, kid, filename, ext, len(data), len(pages), 0, "failed", 1.0,
                 "No readable text extracted.", ""),
            )
            return 0

        total = len(parts)
        if job_id:
            _update_job(job_id, stage="Generating embeddings", progress=0.35, total_chunks=total, processed_chunks=0)
        vecs_list = []
        batch_sz = 16
        for start in range(0, total, batch_sz):
            batch_texts = [p["text"] for p in parts[start:start + batch_sz]]
            vecs_list.append(core.embed(batch_texts, "search_document"))
            done = min(total, start + len(batch_texts))
            if job_id:
                prog = 0.35 + 0.50 * (done / total)
                _update_job(job_id, progress=round(prog, 3), processed_chunks=done)
        vecs = np.vstack(vecs_list) if len(vecs_list) > 1 else vecs_list[0]

        if job_id:
            _update_job(job_id, stage="Saving to SQLite and ChromaDB", progress=0.90)

        preview_text = "\n\n".join(t for _, t in pages if t.strip())[:6000]
        con = core.db()
        old_ids = []
        new_rows = []
        try:
            with con:
                old_ids = [
                    str(r[0]) for r in con.execute(
                        "SELECT id FROM chunks WHERE uid=? AND kb_id=? AND doc=?", (uid, kid, filename)
                    ).fetchall()
                ]
                con.execute("DELETE FROM chunks WHERE uid=? AND kb_id=? AND doc=?", (uid, kid, filename))
                con.execute("DELETE FROM document_pages WHERE uid=? AND kb_id=? AND filename=?", (uid, kid, filename))
                for p, v in zip(parts, vecs):
                    cur = con.execute(
                        """INSERT INTO chunks(uid,kb_id,doc,page,text,vec,model,chunk_index,heading,char_count)
                           VALUES(?,?,?,?,?,?,?,?,?,?)""",
                        (uid, kid, filename, p["page"], p["text"], v.tobytes(), core.EMBED_MODEL,
                         p["chunk_index"], p["heading"], p["char_count"]),
                    )
                    new_rows.append((cur.lastrowid, p, v))
                for p_num, p_txt in pages:
                    con.execute(
                        "INSERT INTO document_pages(uid,kb_id,filename,page,text) VALUES(?,?,?,?,?)",
                        (uid, kid, filename, p_num, p_txt),
                    )
                con.execute(
                    """INSERT INTO documents(uid,kb_id,filename,mime_type,file_size,page_count,chunk_count,status,progress,error,preview_text)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?)
                       ON CONFLICT(uid,kb_id,filename) DO UPDATE SET
                       mime_type=excluded.mime_type, file_size=excluded.file_size,
                       page_count=excluded.page_count, chunk_count=excluded.chunk_count,
                       status='ready', progress=1.0, error=NULL, preview_text=excluded.preview_text,
                       updated_at=CURRENT_TIMESTAMP""",
                    (uid, kid, filename, ext, len(data), len(pages), total, "ready", 1.0, None, preview_text),
                )
        finally:
            con.close()

        col = _get_collection(uid, kid, model=core.EMBED_MODEL)
        if old_ids:
            try:
                col.delete(ids=old_ids)
            except Exception:
                pass
        ids = [str(cid) for cid, _, _ in new_rows]
        embs = [v.tolist() for _, _, v in new_rows]
        docs = [p["text"] for _, p, _ in new_rows]
        metas = [
            {
                "uid": int(uid), "kb_id": int(kid), "doc": filename,
                "page": int(p["page"]) if p["page"] is not None else -1,
                "chunk_index": int(p["chunk_index"]), "heading": p["heading"] or "",
                "model": core.EMBED_MODEL, "embed_dim": int(v.shape[0]),
            }
            for _, p, v in new_rows
        ]
        for i in range(0, len(ids), 100):
            col.upsert(
                ids=ids[i:i + 100],
                embeddings=embs[i:i + 100],
                documents=docs[i:i + 100],
                metadatas=metas[i:i + 100],
            )
        core.run(
            "UPDATE knowledge_bases SET embed_model=?, chroma_collection=? WHERE id=? AND uid=?",
            (core.EMBED_MODEL, col.name, kid, uid),
        )
        if job_id:
            _update_job(job_id, status="completed", stage="Completed", progress=1.0, processed_chunks=total, total_chunks=total)
        return total
    except Exception as exc:
        if job_id:
            _update_job(job_id, status="failed", stage="Failed", progress=1.0, error=str(exc))
        core.run(
            """INSERT INTO documents(uid,kb_id,filename,mime_type,file_size,status,progress,error)
               VALUES(?,?,?,?,?,?,?,?)
               ON CONFLICT(uid,kb_id,filename) DO UPDATE SET
               status='failed', progress=1.0, error=excluded.error, updated_at=CURRENT_TIMESTAMP""",
            (uid, kid, filename, ext, len(data), "failed", 1.0, str(exc)),
        )
        raise

def start_background_indexing(
    uid: int,
    filename: str,
    data: bytes,
    kb_id: int | None = None,
    chunk_size: int | None = None,
    chunk_overlap: int | None = None,
) -> str:
    kid = kb_id if kb_id is not None else ensure_default_kb(uid)
    if not get_kb(uid, kid):
        raise ValueError("Knowledge base not found.")
    job_id = uuid.uuid4().hex
    ext = filename.lower().rsplit(".", 1)[-1] if "." in filename else ""
    core.run(
        "INSERT INTO indexing_jobs(id,uid,kb_id,filename,status,stage,progress) VALUES(?,?,?,?,?,?,?)",
        (job_id, uid, kid, filename, "queued", "Queued", 0.0),
    )
    core.run(
        """INSERT INTO documents(uid,kb_id,filename,mime_type,file_size,status,progress,error)
           VALUES(?,?,?,?,?,?,?,?)
           ON CONFLICT(uid,kb_id,filename) DO UPDATE SET
           status='processing', progress=0.0, error=NULL, updated_at=CURRENT_TIMESTAMP""",
        (uid, kid, filename, ext, len(data), "processing", 0.0, None),
    )

    def _worker():
        try:
            index_document(uid, filename, data, kb_id=kid, chunk_size=chunk_size, chunk_overlap=chunk_overlap, job_id=job_id)
        except Exception:
            pass

    th = threading.Thread(target=_worker, daemon=True)
    _BG_THREADS[job_id] = th
    th.start()
    return job_id

def get_job(uid: int, job_id: str) -> dict | None:
    rows = core.run(
        """SELECT id,uid,kb_id,filename,status,stage,progress,total_chunks,processed_chunks,error,created_at,updated_at
           FROM indexing_jobs WHERE id=? AND uid=?""",
        (job_id, uid),
    )
    if not rows:
        return None
    r = rows[0]
    return {
        "id": r[0], "uid": r[1], "kb_id": r[2], "filename": r[3], "status": r[4],
        "stage": r[5], "progress": r[6], "total_chunks": r[7], "processed_chunks": r[8],
        "error": r[9], "created_at": r[10], "updated_at": r[11],
    }

def list_jobs(uid: int, kb_id: int | None = None, limit: int = 20) -> list[dict]:
    if kb_id is not None:
        rows = core.run(
            """SELECT id,uid,kb_id,filename,status,stage,progress,total_chunks,processed_chunks,error,created_at,updated_at
               FROM indexing_jobs WHERE uid=? AND kb_id=? ORDER BY rowid DESC LIMIT ?""",
            (uid, kb_id, limit),
        )
    else:
        rows = core.run(
            """SELECT id,uid,kb_id,filename,status,stage,progress,total_chunks,processed_chunks,error,created_at,updated_at
               FROM indexing_jobs WHERE uid=? ORDER BY rowid DESC LIMIT ?""",
            (uid, limit),
        )
    return [
        {
            "id": r[0], "uid": r[1], "kb_id": r[2], "filename": r[3], "status": r[4],
            "stage": r[5], "progress": r[6], "total_chunks": r[7], "processed_chunks": r[8],
            "error": r[9], "created_at": r[10], "updated_at": r[11],
        }
        for r in rows
    ]

def list_documents(uid: int, kb_id: int | None = None) -> list[dict]:
    if kb_id is not None:
        rows = core.run(
            """SELECT id,kb_id,filename,mime_type,file_size,page_count,chunk_count,status,progress,error,created_at,updated_at
               FROM documents WHERE uid=? AND kb_id=? ORDER BY id DESC""",
            (uid, kb_id),
        )
    else:
        rows = core.run(
            """SELECT id,kb_id,filename,mime_type,file_size,page_count,chunk_count,status,progress,error,created_at,updated_at
               FROM documents WHERE uid=? ORDER BY id DESC""",
            (uid,),
        )
    return [
        {
            "id": r[0], "kb_id": r[1], "filename": r[2], "mime_type": r[3] or "",
            "file_size": r[4] or 0, "page_count": r[5] or 0, "chunk_count": r[6] or 0,
            "status": r[7] or "ready", "progress": r[8] if r[8] is not None else 1.0,
            "error": r[9], "created_at": r[10], "updated_at": r[11],
        }
        for r in rows
    ]

def get_document_preview(uid: int, filename: str, kb_id: int | None = None) -> dict | None:
    kid = kb_id if kb_id is not None else ensure_default_kb(uid)
    doc_rows = core.run(
        """SELECT filename,mime_type,file_size,page_count,chunk_count,status,error,preview_text
           FROM documents WHERE uid=? AND kb_id=? AND filename=?""",
        (uid, kid, filename),
    )
    if not doc_rows:
        return None
    d = doc_rows[0]
    page_rows = core.run(
        "SELECT page,text FROM document_pages WHERE uid=? AND kb_id=? AND filename=? ORDER BY COALESCE(page, 0), id",
        (uid, kid, filename),
    )
    pages = [{"page": r[0], "text": r[1]} for r in page_rows]
    if not pages and d[7]:
        pages = [{"page": None, "text": d[7]}]
    return {
        "kb_id": kid, "filename": d[0], "mime_type": d[1], "file_size": d[2],
        "page_count": d[3], "chunk_count": d[4], "status": d[5], "error": d[6],
        "pages": pages,
        "text": "\n\n".join(p["text"] for p in pages) if pages else (d[7] or ""),
    }

def get_document_chunks(uid: int, filename: str, kb_id: int | None = None,
                        search: str = "", offset: int = 0, limit: int = 50) -> dict:
    kid = kb_id if kb_id is not None else ensure_default_kb(uid)
    if not get_kb(uid, kid):
        return {"total": 0, "chunks": []}
    q = f"%{search.strip()}%" if search and search.strip() else "%"
    total = core.run(
        "SELECT COUNT(*) FROM chunks WHERE uid=? AND kb_id=? AND doc=? AND text LIKE ?",
        (uid, kid, filename, q),
    )[0][0]
    rows = core.run(
        """SELECT id,chunk_index,page,heading,char_count,text,model
           FROM chunks WHERE uid=? AND kb_id=? AND doc=? AND text LIKE ?
           ORDER BY COALESCE(chunk_index, id), id LIMIT ? OFFSET ?""",
        (uid, kid, filename, q, int(limit), int(offset)),
    )
    return {
        "kb_id": kid,
        "filename": filename,
        "total": total,
        "chunks": [
            {
                "id": r[0], "chunk_index": r[1] if r[1] is not None else i + offset,
                "page": r[2], "heading": r[3] or "", "char_count": r[4] if r[4] is not None else len(r[5]),
                "text": r[5], "model": r[6],
            }
            for i, r in enumerate(rows)
        ],
    }

def delete_document(uid: int, doc: str, kb_id: int | None = None) -> int:
    kb_ids = [kb_id] if kb_id is not None else [r[0] for r in core.run(
        "SELECT DISTINCT kb_id FROM chunks WHERE uid=? AND doc=? UNION SELECT DISTINCT kb_id FROM documents WHERE uid=? AND filename=?",
        (uid, doc, uid, doc),
    )]
    deleted = 0
    con = core.db()
    try:
        with con:
            for kid in kb_ids:
                if kid is None:
                    continue
                cids = [str(r[0]) for r in con.execute(
                    "SELECT id FROM chunks WHERE uid=? AND kb_id=? AND doc=?", (uid, kid, doc)
                ).fetchall()]
                con.execute("DELETE FROM chunks WHERE uid=? AND kb_id=? AND doc=?", (uid, kid, doc))
                con.execute("DELETE FROM document_pages WHERE uid=? AND kb_id=? AND filename=?", (uid, kid, doc))
                con.execute("DELETE FROM documents WHERE uid=? AND kb_id=? AND filename=?", (uid, kid, doc))
                deleted += len(cids)
                if cids:
                    try:
                        _get_collection(uid, kid).delete(ids=cids)
                    except Exception:
                        pass
    finally:
        con.close()
    return deleted

def migrate_kb_embeddings(
    uid: int,
    kb_id: int | None = None,
    target_model: str | None = None,
    delete_old: bool = False,
) -> list[dict]:
    """Re-embed KB chunks into a versioned ChromaDB collection, validate it, and preserve old collections until success."""
    target = (target_model or core.EMBED_MODEL).strip()
    kb_ids = [kb_id] if kb_id is not None else [r[0] for r in core.run("SELECT id FROM knowledge_bases WHERE uid=? ORDER BY id", (uid,))]
    reports = []
    for kid in kb_ids:
        kb_info = get_kb(uid, kid)
        if not kb_info:
            continue
        old_model = kb_info["embed_model"]
        existing_cols = [c["name"] for c in list_kb_collections(uid, kid)]
        new_col_name = _col_name(uid, kid, model=target, version=2)
        rows = core.run(
            "SELECT id,doc,page,text,chunk_index,heading FROM chunks WHERE uid=? AND kb_id=? ORDER BY id",
            (uid, kid),
        )
        if not rows:
            _get_collection(uid, kid, model=target, name=new_col_name)
            core.run(
                "UPDATE knowledge_bases SET embed_model=?, chroma_collection=? WHERE id=? AND uid=?",
                (target, new_col_name, kid, uid),
            )
            reports.append({
                "kb_id": kid, "old_model": old_model, "new_model": target,
                "old_collections": [c for c in existing_cols if c != new_col_name],
                "new_collection": new_col_name, "migrated_chunks": 0,
                "embed_dim": core.expected_embed_dim(target),
                "validated": True, "old_preserved": True,
            })
            continue

        # Build isolated staging collection name if re-indexing into the same versioned name
        stage_name = f"{new_col_name}_tmp_{uuid.uuid4().hex[:6]}" if new_col_name in existing_cols else new_col_name
        vecs = core.embed([r[3] for r in rows], "search_document", model=target)
        dim = int(vecs.shape[1]) if vecs.ndim == 2 else 0
        if vecs.shape[0] != len(rows) or dim <= 0:
            raise RuntimeError(f"Invalid embedding output from '{target}': shape={vecs.shape}")

        # Populate new collection without touching existing collection or SQLite rows
        stage_col = _get_collection(uid, kid, model=target, name=stage_name)
        ids = [str(r[0]) for r in rows]
        embs = [v.tolist() for v in vecs]
        docs = [r[3] for r in rows]
        metas = [
            {
                "uid": int(uid), "kb_id": int(kid), "doc": r[1],
                "page": int(r[2]) if r[2] is not None else -1,
                "chunk_index": int(r[4]) if r[4] is not None else 0,
                "heading": r[5] or "", "model": target, "embed_dim": dim,
                "collection_version": 2,
            }
            for r in rows
        ]
        for i in range(0, len(ids), 100):
            stage_col.upsert(ids=ids[i:i + 100], embeddings=embs[i:i + 100], documents=docs[i:i + 100], metadatas=metas[i:i + 100])

        # Validate count & smoke query BEFORE updating SQLite or removing old collection
        if stage_col.count() != len(rows):
            _delete_collection(uid, kid, name=stage_name)
            raise RuntimeError(f"Migration validation failed: expected {len(rows)} vectors in {stage_name}, got {stage_col.count()}.")
        smoke = stage_col.query(query_embeddings=[vecs[0].tolist()], n_results=1, where={"uid": int(uid)}, include=["metadatas"])
        if not (smoke.get("ids") and smoke["ids"][0]):
            _delete_collection(uid, kid, name=stage_name)
            raise RuntimeError(f"Migration smoke query failed on collection {stage_name}.")

        # Validation passed -> commit SQLite atomically
        core.run_many(
            "UPDATE chunks SET vec=?, model=? WHERE id=? AND uid=?",
            [(v.tobytes(), target, r[0], uid) for r, v in zip(rows, vecs)],
        )
        core.run(
            "UPDATE knowledge_bases SET embed_model=?, chroma_collection=? WHERE id=? AND uid=?",
            (target, stage_name, kid, uid),
        )

        old_cols = [c for c in existing_cols if c != stage_name]
        if delete_old:
            for oc in old_cols:
                _delete_collection(uid, kid, name=oc)

        reports.append({
            "kb_id": kid, "old_model": old_model, "new_model": target,
            "old_collections": old_cols, "new_collection": stage_name,
            "migrated_chunks": len(rows), "embed_dim": dim,
            "validated": True, "old_preserved": not delete_old,
        })
    return reports

def reindex_kb(uid: int, kb_id: int | None = None) -> int:
    reports = migrate_kb_embeddings(uid, kb_id=kb_id, target_model=core.EMBED_MODEL, delete_old=False)
    return sum(r["migrated_chunks"] for r in reports)
