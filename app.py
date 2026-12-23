import csv, io, json, time
import streamlit as st
import core
import kb
import ollama

st.set_page_config(page_title="TrustRAG", page_icon="🛡️", layout="wide")
ss = st.session_state

if "uid" not in ss:
    st.title("🛡️ TrustRAG")
    name = st.text_input("Username").strip()
    pw = st.text_input("Password (6+ characters)", type="password")
    a, b = st.columns(2)
    if a.button("Log in", type="primary"):
        uid = core.login(name, pw)
        if uid:
            ss.uid = uid
            st.rerun()
        st.error("Wrong username or password.")
    if b.button("Register"):
        if core.register(name, pw):
            st.success("Account created. Now log in.")
        else:
            st.error("Username taken, or password too short.")
    st.stop()

with st.sidebar:
    page = st.radio("Menu", ["Chat", "Knowledge base", "Evaluation", "Analytics", "Models"])
    user_kbs = kb.list_kbs(ss.uid)
    kb_options = [None] + [item["id"] for item in user_kbs]
    kb_labels = {None: "All knowledge bases", **{item["id"]: f"{item['name']} ({item['doc_count']} docs)" for item in user_kbs}}
    active_kb_id = st.selectbox("Knowledge base", kb_options, format_func=lambda x: kb_labels.get(x, str(x)))
    mode = st.selectbox("Answer mode", ["Auto", "Documents", "General"])
    threshold = st.slider("Evidence threshold", 0.3, 0.9, 0.55, 0.05)
    installed = ollama.models()
    chat_models = [m for m in installed or [] if "embed" not in m]
    if installed is None:
        st.error("Ollama disconnected. Run: ollama serve")
    else:
        st.success("Ollama connected")
    model = st.selectbox("Chat model", chat_models,
                         index=chat_models.index(core.MODEL) if core.MODEL in chat_models else 0) if chat_models else None
    if installed is not None:
        for need in ([] if chat_models else [core.MODEL]) + (
                [] if any(m.split(":")[0] == core.EMBED_MODEL.split(":")[0] for m in installed) else [core.EMBED_MODEL]):
            st.warning(f"Run: ollama pull {need}")
    temperature = st.slider("Temperature", 0.0, 1.0, 0.2, 0.1)
    if ss.get("chat") and st.button("Delete this chat"):
        core.run("DELETE FROM messages WHERE chat=? AND chat IN (SELECT id FROM chats WHERE uid=?)", (ss.chat, ss.uid))
        core.run("DELETE FROM chats WHERE id=? AND uid=?", (ss.pop("chat"), ss.uid))
        st.rerun()
    if st.button("New chat"):
        ss.pop("chat", None)
        st.rerun()
    if ss.get("chat"):
        new = st.text_input("Rename this chat", key=f"r{ss.chat}")
        if st.button("Rename") and new.strip():
            core.run("UPDATE chats SET title=? WHERE id=? AND uid=?", (new.strip(), ss.chat, ss.uid))
            st.rerun()
    find = st.text_input("Search chats")
    for cid, title in core.run("""SELECT id,title FROM chats WHERE uid=? AND (title LIKE ? OR id IN
            (SELECT chat FROM messages WHERE text LIKE ?)) ORDER BY id DESC LIMIT 50""",
            (ss.uid, f"%{find}%", f"%{find}%")):
        if st.button(title, key=f"c{cid}"):
            ss.chat = cid
            st.rerun()
    if st.button("Log out"):
        ss.clear()
        st.rerun()

def show_sources(sources):
    if sources:
        with st.expander("Sources"):
            for n, s in enumerate(sources, 1):
                st.markdown(f"**[{n}] {s['doc']}**" + (f", page {s['page']}" if s["page"] else ""))
                st.caption(s["text"])
                if "score" in s:
                    st.caption(f"Similarity: {s['score']}")

LABEL = {"rag": "From your documents", "general": "General AI, not from your documents",
         "fallback": "Not enough evidence"}

if page == "Chat":
    st.title("Chat")
    msgs = core.run("SELECT role,text,route,sources FROM messages WHERE chat=? ORDER BY id", (ss.get("chat"),))
    for role, text, route, sources in msgs:
        with st.chat_message(role):
            st.markdown(text)
            if role == "assistant":
                st.caption(LABEL.get(route, ""))
                srcs = json.loads(sources)
                if isinstance(srcs, dict):
                    checks, srcs = srcs["checks"], srcs["sources"]
                    with st.expander(f"Evidence check: {sum(c['source'] > 0 for c in checks)}/{len(checks)} statements supported"):
                        for c in checks:
                            st.markdown(f"✅ [{c['source']}] {c['claim']}" if c["source"] else f"⚠️ Unsupported: {c['claim']}")
                        st.caption("Judged by the local model. It can be wrong, so check the passages.")
                elif route == "rag":
                    st.caption("Evidence not verified.")
                show_sources(srcs)
    q = st.chat_input("Ask a question", disabled=not model)
    user_msgs = [m[1] for m in msgs if m[0] == "user"]
    if msgs and user_msgs and model and st.button("Regenerate"):
        ss.redo = True
        q = user_msgs[-1]
    if q:
        redo = ss.pop("redo", False)
        past = msgs[:-2] if redo and len(msgs) >= 2 else msgs
        st.chat_message("user").markdown(q)
        try:
            stop_slot = st.empty()
            if stop_slot.button("Stop (discards this answer)", key="stop_gen"):
                st.warning("Generation stopped.")
                st.stop()
            start = time.time()
            with st.spinner("Searching..."):
                stream, route, sources = core.answer(ss.uid, q, [(m[0], m[1]) for m in past],
                                                     mode, threshold, model, temperature, kb_id=active_kb_id)
            text = st.chat_message("assistant").write_stream(stream)
            stop_slot.empty()
            if core.FALLBACK in text:
                route, sources = "fallback", []
            seconds = time.time() - start
            with st.spinner("Checking evidence..."):
                checks = core.verify(text, sources, model)
        except Exception as e:
            st.error(f"Could not get an answer: {e}")
            st.stop()
        if "chat" not in ss:
            ss.chat = core.run("INSERT INTO chats(uid,title) VALUES(?,?)", (ss.uid, q[:35]))
        if redo:
            last_ids = [r[0] for r in core.run(
                "SELECT id FROM messages WHERE chat=? ORDER BY id DESC LIMIT 2", (ss.chat,))]
            for mid in last_ids:
                core.run("DELETE FROM messages WHERE id=? AND chat=?", (mid, ss.chat))
        core.save(ss.chat, "user", q)
        core.save(ss.chat, "assistant", text, route, {"sources": sources, "checks": checks} if checks else sources)
        core.run("INSERT INTO stats(uid,route,model,seconds) VALUES(?,?,?,?)", (ss.uid, route, model, seconds))
        st.rerun()

elif page == "Knowledge base":
    st.title("Knowledge bases")
    user_kbs = kb.list_kbs(ss.uid)
    kb_map = {item["id"]: item for item in user_kbs}
    selected_kb_id = st.selectbox(
        "Manage knowledge base",
        [item["id"] for item in user_kbs],
        index=0,
        format_func=lambda kid: f"{kb_map[kid]['name']} ({kb_map[kid]['doc_count']} docs, {kb_map[kid]['chunk_count']} chunks)",
    )
    active_kb = kb_map[selected_kb_id]

    with st.expander("Create new knowledge base"):
        c_name = st.text_input("KB name", key="new_kb_name")
        c_desc = st.text_input("Description", key="new_kb_desc")
        ca, cb = st.columns(2)
        c_size = ca.number_input("Default chunk size (words)", 50, 1500, 180, step=10, key="new_kb_size")
        c_ov = cb.number_input("Default chunk overlap (words)", 0, 500, 40, step=5, key="new_kb_ov")
        if st.button("Create knowledge base"):
            try:
                kb.create_kb(ss.uid, c_name, c_desc, int(c_size), int(c_ov))
                st.success(f"Created knowledge base '{c_name.strip()}'.")
                st.rerun()
            except Exception as e:
                st.error(str(e))

    with st.expander("Chunking settings & KB actions"):
        ea, eb, ec = st.columns([2, 2, 1])
        kb_chunk_size = ea.number_input("Chunk size (words)", 50, 1500, int(active_kb["chunk_size"]), step=10)
        kb_chunk_ov = eb.number_input("Chunk overlap (words)", 0, 500, int(active_kb["chunk_overlap"]), step=5)
        if ec.button("Save KB settings"):
            try:
                kb.update_kb(ss.uid, selected_kb_id, chunk_size=int(kb_chunk_size), chunk_overlap=int(kb_chunk_ov))
                st.success("Saved chunking settings.")
                st.rerun()
            except Exception as e:
                st.error(str(e))
        if len(user_kbs) > 1 and st.button("Delete this knowledge base"):
            kb.delete_kb(ss.uid, selected_kb_id)
            st.rerun()

    files = st.file_uploader("Upload documents", type=["pdf", "docx", "txt", "md", "csv"], accept_multiple_files=True)
    bg_mode = st.checkbox("Index in background", value=False)
    if st.button("Process", type="primary") and files:
        if bg_mode:
            for f in files:
                try:
                    jid = kb.start_background_indexing(
                        ss.uid, f.name, f.getvalue(), kb_id=selected_kb_id,
                        chunk_size=int(kb_chunk_size), chunk_overlap=int(kb_chunk_ov),
                    )
                    st.info(f"Queued {f.name} (job {jid[:8]}).")
                except Exception as e:
                    st.error(f"{f.name}: {e}")
        else:
            pbar = st.progress(0.0, text="Starting ingestion...")
            for idx, f in enumerate(files, 1):
                try:
                    with st.spinner(f"Processing {f.name}..."):
                        n = kb.index_document(
                            ss.uid, f.name, f.getvalue(), kb_id=selected_kb_id,
                            chunk_size=int(kb_chunk_size), chunk_overlap=int(kb_chunk_ov),
                        )
                    pbar.progress(idx / len(files), text=f"Processed {idx}/{len(files)}: {f.name}")
                    if n:
                        st.success(f"{f.name}: {n} structure-aware chunks indexed in ChromaDB")
                    else:
                        st.warning(f"{f.name}: no readable text")
                except Exception as e:
                    st.error(f"{f.name}: {e}")

    jobs = kb.list_jobs(ss.uid, kb_id=selected_kb_id, limit=10)
    if jobs:
        with st.expander("Background indexing progress", expanded=any(j["status"] in ("queued", "processing") for j in jobs)):
            if st.button("Refresh status"):
                st.rerun()
            for j in jobs[:5]:
                st.write(f"**{j['filename']}** — {j['stage']} ({j['status']})" + (f" — {j['error']}" if j["error"] else ""))
                st.progress(float(j["progress"] or 0.0))

    if st.button("Re-index KB"):
        try:
            st.success(f"Re-indexed {kb.reindex_kb(ss.uid, selected_kb_id)} chunks into ChromaDB")
        except Exception as e:
            st.error(f"Re-index failed: {e}")

    docs_list = kb.list_documents(ss.uid, kb_id=selected_kb_id)
    for d in docs_list:
        c1, c2, c3, c4 = st.columns([4, 1, 1, 1])
        c1.write(f"{d['filename']} ({d['chunk_count']} chunks, {d['status']})")
        if c2.button("Preview", key=f"prev_{selected_kb_id}_{d['filename']}"):
            ss.preview_doc = (selected_kb_id, d["filename"])
        if c3.button("Chunks", key=f"chk_{selected_kb_id}_{d['filename']}"):
            ss.chunk_doc = (selected_kb_id, d["filename"])
        if c4.button("Delete", key=f"d_{selected_kb_id}_{d['filename']}"):
            kb.delete_document(ss.uid, d["filename"], kb_id=selected_kb_id)
            st.rerun()

    if ss.get("preview_doc") and ss.preview_doc[0] == selected_kb_id:
        prev = kb.get_document_preview(ss.uid, ss.preview_doc[1], kb_id=selected_kb_id)
        if prev:
            st.subheader(f"Document preview: {prev['filename']}")
            for pg in prev["pages"]:
                if pg["page"]:
                    st.caption(f"Page {pg['page']}")
                st.text(pg["text"][:3000])

    if ss.get("chunk_doc") and ss.chunk_doc[0] == selected_kb_id:
        st.subheader(f"Chunk viewer: {ss.chunk_doc[1]}")
        c_filter = st.text_input("Filter chunks", key="chunk_filter")
        cdata = kb.get_document_chunks(ss.uid, ss.chunk_doc[1], kb_id=selected_kb_id, search=c_filter, limit=50)
        st.caption(f"Showing {len(cdata['chunks'])} of {cdata['total']} chunks")
        for ch in cdata["chunks"]:
            hdr = f"Chunk #{ch['chunk_index']}" + (f" · p.{ch['page']}" if ch["page"] else "") + (f" · {ch['heading']}" if ch["heading"] else "") + f" ({ch['char_count']} chars)"
            with st.expander(hdr):
                st.write(ch["text"])

elif page == "Evaluation":
    st.title("RAG & retrieval evaluation")
    st.write("Upload a CSV with `question`, `doc`/`page` or `relevant_passages` (semicolon-separated `doc:page`), and optional `reference` answer.")
    f = st.file_uploader("Test questions", type="csv")
    c1, c2, c3 = st.columns(3)
    k = c1.number_input("K", 1, 10, 4)
    eval_method = c2.selectbox("RAG method", ["Hybrid + rerank", "Hybrid", "Vector", "BM25"])
    use_ragas = c3.checkbox("Use RAGAS (local Ollama)", value=True)
    b1, b2 = st.columns(2)
    if f and b1.button("Compare retrieval methods", type="primary"):
        try:
            tests = list(csv.DictReader(io.StringIO(f.getvalue().decode("utf-8-sig"))))
            with st.spinner("Evaluating retrieval methods..."):
                for m in ["Vector", "BM25", "Hybrid", "Hybrid + rerank"]:
                    core.run("INSERT INTO evals(uid,kb_id,result) VALUES(?,?,?)",
                             (ss.uid, active_kb_id, json.dumps(core.evaluate(ss.uid, tests, m, k, kb_id=active_kb_id))))
        except Exception as e:
            st.error(f"Evaluation failed: {e}")
    if f and b2.button("Run full RAG + RAGAS evaluation", disabled=not model):
        try:
            tests = list(csv.DictReader(io.StringIO(f.getvalue().decode("utf-8-sig"))))
            with st.spinner(f"Evaluating RAG quality with {model}..."):
                full_res = core.evaluate_rag(ss.uid, tests, method=eval_method, k=k, chat_model=model, use_ragas=use_ragas, kb_id=active_kb_id)
                core.run("INSERT INTO evals(uid,kb_id,result) VALUES(?,?,?)", (ss.uid, active_kb_id, json.dumps(full_res)))
                if full_res.get("ragas_error"):
                    st.warning(f"RAGAS fallback note: {full_res['ragas_error']}")
        except Exception as e:
            st.error(f"Full RAG evaluation failed: {e}")
    results = [{"run_at": ts, **json.loads(r)} for r, ts in
               core.run("SELECT result,ts FROM evals WHERE uid=? ORDER BY id DESC", (ss.uid,))]
    if results:
        summary_rows = [{key: val for key, val in row.items() if key != "details"} for row in results]
        st.dataframe(summary_rows)
        latest_full = next((r for r in results if r.get("details")), None)
        if latest_full:
            st.subheader("Latest full RAG evaluation")
            m1, m2, m3, m4, m5, m6 = st.columns(6)
            m1.metric("Recall@K", latest_full.get("recall_at_k") if latest_full.get("recall_at_k") is not None else "-")
            m2.metric("Ctx Precision", latest_full.get("context_precision") if latest_full.get("context_precision") is not None else "-")
            m3.metric("Ctx Recall", latest_full.get("context_recall") if latest_full.get("context_recall") is not None else "-")
            m4.metric("Faithfulness", latest_full.get("faithfulness") if latest_full.get("faithfulness") is not None else "-")
            m5.metric("Answer Rel.", latest_full.get("answer_relevance") if latest_full.get("answer_relevance") is not None else "-")
            m6.metric("Citation Supp.", latest_full.get("citation_support_rate") if latest_full.get("citation_support_rate") is not None else "-")
            with st.expander("Per-question breakdown"):
                st.dataframe([{k_: v_ for k_, v_ in d.items() if k_ != "retrieved"} for d in latest_full["details"]])
        chart_rows = {r["method"]: r["mrr"] for r in results[:4] if r.get("mrr") is not None}
        if chart_rows:
            st.bar_chart(chart_rows, y_label="MRR (latest run)")
        out = io.StringIO()
        fieldnames = list(dict.fromkeys(key for row in summary_rows for key in row.keys()))
        w = csv.DictWriter(out, fieldnames, extrasaction="ignore")
        w.writeheader()
        w.writerows(summary_rows)
        st.download_button("Download CSV", out.getvalue(), "evaluation.csv")
        if not core._reranker():
            st.warning("Reranker unavailable: 'Hybrid + rerank' results are plain Hybrid.")

elif page == "Analytics":
    st.title("Analytics")
    rows = core.run("SELECT route,model,seconds,date(ts) FROM stats WHERE uid=?", (ss.uid,))
    a, b, c = st.columns(3)
    a.metric("Answers generated", len(rows))
    b.metric("Documents", core.run("SELECT COUNT(DISTINCT doc) FROM chunks WHERE uid=?", (ss.uid,))[0][0])
    c.metric("Average response (s)", round(sum(r[2] for r in rows) / len(rows), 1) if rows else "-")
    for title, col in (("By route", 0), ("By model", 1), ("Per day", 3)):
        if rows:
            st.subheader(title)
            counts = {}
            for r in rows:
                counts[r[col]] = counts.get(r[col], 0) + 1
            st.bar_chart(counts)

else:
    st.title("Ollama models")
    if installed is None:
        st.error("Ollama is not reachable. Start it with: ollama serve")
    else:
        if installed:
            st.table([{"installed model": m} for m in installed])
        else:
            st.info("No Ollama models installed yet.")
        st.code(f"ollama pull {core.MODEL}\nollama pull {core.EMBED_MODEL}")
        st.caption(f"Embedding model: {core.EMBED_MODEL} (change with EMBED_MODEL, then re-index).")
        if model and st.button(f"Test {model}"):
            try:
                st.write_stream(ollama.chat(model, [{"role": "user", "content": "Say hello in one sentence."}]))
            except Exception as e:
                st.error(str(e))
