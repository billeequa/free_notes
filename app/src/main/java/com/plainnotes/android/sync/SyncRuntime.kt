package com.plainnotes.android.sync

import android.content.Context
import android.net.Uri
import androidx.work.*
import com.plainnotes.android.data.NotesRepository
import com.plainnotes.android.data.Workspace
import com.plainnotes.android.data.TodoItem
import com.plainnotes.android.model.EditableNote
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

object SyncRuntime {
    private const val PERIODIC="jnotes-cloud-periodic"
    private const val IMMEDIATE="jnotes-cloud-now"
    private val stores=ConcurrentHashMap<String,SyncStore>()
    val workerMutex=Mutex()
    val editing: MutableSet<String> = ConcurrentHashMap.newKeySet()
    val localChanges=MutableSharedFlow<Unit>(extraBufferCapacity=1)
    fun prefs(c: Context)=c.applicationContext.getSharedPreferences("web-sync",Context.MODE_PRIVATE)
    fun enabled(c: Context)=prefs(c).getBoolean("enabled",false)
    fun store(c: Context, workspace: Workspace = Workspace.PERSONAL): SyncStore = stores.getOrPut(c.applicationContext.filesDir.path + workspace.name) {SyncStore(c.applicationContext,workspace)}
    fun status(c: Context,text: String,workspace: Workspace = Workspace.PERSONAL) {prefs(c).edit().putString(if(workspace == Workspace.WORK) "work_status" else "status",text).apply()}
    fun captureNote(c: Context,note: EditableNote,previous: Uri?=null,workspace: Workspace = Workspace.PERSONAL, fromNewNote: Boolean = false) {
        if(!enabled(c))return
        try {
            val s=store(c,workspace);val local="note:${note.documentUri}"
            if(previous!=null)s.move("note:$previous",local)
            val id=s.idFor(local)
            if(fromNewNote && workspace == Workspace.PERSONAL) s.setMeta("new-personal:$id", "yes")
            if(s.capture(local,SyncPayload.note(note,id),note.isTrashed))schedule(c)
        }catch(e:Exception){status(c,"Saved on phone — sync queue needs repair",workspace)}
    }
    fun prepareLocalMove(c: Context,source: EditableNote,updated: EditableNote,targetName: String,rawText: String? = null,workspace: Workspace = Workspace.PERSONAL) {
        if(!enabled(c))return
        try {
            val s=store(c,workspace);val id=s.idFor("note:${source.documentUri}")
            val intent=JSONObject().put("id",id).put("payload",SyncPayload.note(updated,id)).put("deleted",updated.isTrashed)
                .put("source",source.documentUri.toString()).put("expected",SyncPayload.canonical(SyncPayload.note(source,id)))
                .put("record_content",s.record(id)!!.content).put("target_name",targetName)
            if(rawText!=null)intent.put("raw_text",rawText)
            s.setApply(id,intent)
        }catch(e:Exception){status(c,"Saved on phone — move identity needs sync repair",workspace)}
    }
    fun completeLocalMove(c: Context,uri: Uri,workspace: Workspace = Workspace.PERSONAL) {
        if(!enabled(c))return
        try {val s=store(c,workspace);s.byLocal("note:$uri")?.let {s.clearApply(it.id)}}catch(e:Exception){status(c,"Saved on phone — sync repair needed",workspace)}
    }
    fun captureTodos(c: Context,items: List<TodoItem>,schedule: Boolean=true,previous: List<TodoItem>? = null,workspace: Workspace = Workspace.PERSONAL) {
        if(!enabled(c))return
        try {
            val s=store(c,workspace)
            val changed=if(previous==null)captureTodosStrict(s,items) else {
                val old=previous.associateBy {it.id};val current=items.associateBy {it.id};var changed=false
                for(t in items)if(t!=old[t.id]) {s.idFor("task:${t.id}");changed=s.capture("task:${t.id}",SyncPayload.task(t),false)||changed}
                for(t in previous)if(t.id !in current) {s.idFor("task:${t.id}");changed=s.capture("task:${t.id}",SyncPayload.task(t),true)||changed}
                changed
            }
            if(changed&&schedule)SyncRuntime.schedule(c)
        }catch(e:Exception){status(c,"Saved on phone — sync queue needs repair",workspace)}
    }
    fun captureTodosStrict(s: SyncStore,items: List<TodoItem>): Boolean {
        var changed=false
        val existing=s.taskRecords().associateBy {it.id}
        for(t in items){
            val payload=SyncPayload.task(t);val old=existing[t.id]
            if(old==null || old.deleted || old.content!=SyncPayload.canonical(payload)) {s.idFor("task:${t.id}");changed=s.capture("task:${t.id}",payload,false)||changed}
        }
        val present=items.mapTo(hashSetOf()){it.id}
        for(r in existing.values.filter {!it.deleted&&it.id !in present})
            if(r.content!="{}")changed=s.capture(r.local,JSONObject(r.content),true)||changed
        return changed
    }
    fun schedule(c: Context,periodic: Boolean=false,continuation: Boolean=false) {
        if(!enabled(c)||SyncHealth.paused(c))return
        SyncHealth.starting(c)
        try {
            val work=WorkManager.getInstance(c.applicationContext)
            val constraints=Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
            fun observe(operation: Operation) {
                operation.result.addListener({
                    try {operation.result.get();SyncHealth.started(c)}
                    catch(e:Exception){SyncHealth.pause(c)}
                },java.util.concurrent.Executor { it.run() })
            }
            if(periodic)observe(work.enqueueUniquePeriodicWork(PERIODIC,ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<SyncWorker>(15,TimeUnit.MINUTES).setConstraints(constraints).setBackoffCriteria(BackoffPolicy.EXPONENTIAL,30,TimeUnit.SECONDS).build()))
            observe(work.enqueueUniqueWork(IMMEDIATE,if(continuation)ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.KEEP,
                OneTimeWorkRequestBuilder<SyncWorker>().setConstraints(constraints).setBackoffCriteria(BackoffPolicy.EXPONENTIAL,30,TimeUnit.SECONDS).build()))
        }catch(e:Exception){SyncHealth.pause(c);throw java.io.IOException(SyncHealth.MESSAGE,e)}
        catch(e:LinkageError){SyncHealth.pause(c);throw java.io.IOException(SyncHealth.MESSAGE,e)}
    }
    fun retry(c: Context) {
        SyncHealth.retry(c)
        status(c,"Sync requested — waiting for network")
        status(c,"Sync requested — waiting for network",Workspace.WORK)
        schedule(c,periodic=true)
    }
    fun disable(c: Context) {
        prefs(c).edit().putBoolean("enabled",false).putString("status","Saved on phone — sync disabled").commit()
        // Initialize WorkManager only if sync has actually been configured.
        if(prefs(c).contains("url")) runCatching {
            val work=WorkManager.getInstance(c)
            work.cancelUniqueWork(PERIODIC);work.cancelUniqueWork(IMMEDIATE)
        }
        // Keep a wrapped credential for safe re-enable; no unwrapped key survives a worker.
    }
    private fun linkedDeployment(c: Context) = if(c.getDatabasePath("web-sync.db").exists()) store(c).meta("deployment") else ""
    data class Setup(val api: SyncApi,val bootstrap: JSONObject,val owner: String,val keyId: String,val key: ByteArray,val vault: JSONObject,var recoveryCode: String?)
    fun accountWebsite(c: Context,customWeb: String? = SyncConnection.customWebsite(c)): String =
        SyncConnection.prepare(c,linkedDeployment(c),customWeb).service.web

    fun signIn(c: Context,email: String,password: String,customWeb: String? = SyncConnection.customWebsite(c)): Setup =
        signIn(c,SyncConnection.prepare(c,linkedDeployment(c),customWeb).api,email,password)

    /** Normal sign-in never sends email, changes a password, or rotates the recovery code. */
    internal fun signIn(c: Context,api: SyncApi,email: String,password: String): Setup {
        val b=api.bootstrap();val expected=linkedDeployment(c)
        if(b.getString("deployment_id")!=api.connection!!.deployment || expected.isNotEmpty() && expected!=b.getString("deployment_id"))throw SyncConnection.ConfigurationChanged()
        val credentials=SyncCrypto.derive(password,b)
        var key: ByteArray?=null
        try {
            val owner=api.signIn(email.trim(),credentials.auth).getJSONObject("user").getString("id")
            val state=api.vault();val prior=state.optJSONObject("vault")
            if(expected.isNotEmpty()) {
                val previous=store(c)
                if(owner!=previous.meta("owner") || prior?.optString("key_id")!=previous.meta("key_id"))throw SyncApi.CloudChanged()
            }
            if(prior==null)throw SyncApi.SetupRequired()
            val keyId=prior.getString("key_id")
            val aad=SyncCrypto.vaultAAD(b.getString("deployment_id"),owner,keyId,"password")
            var usedStaged=false
            key=try {SyncCrypto.open(credentials.wrap,prior.getJSONObject("password_envelope"),aad)}catch(e:Exception) {
                val staged=prior.optJSONObject("staged_envelope") ?: throw SyncApi.InvalidCredentials()
                val opened=try {SyncCrypto.open(credentials.wrap,staged,aad)}catch(e:Exception){throw SyncApi.InvalidCredentials()}
                usedStaged=true;opened
            }
            require(key.size==32){"Invalid notebook key"}
            // Finish an interrupted password change only after authenticating and opening its envelope.
            if(usedStaged)api.rpc("finish_password",JSONObject().put("p_transition_id",prior.getString("transition_id")))
            return Setup(api,b,owner,keyId,key,api.vault(),null)
        }catch(e:Exception){key?.fill(0);api.session=null;throw e}
        finally{credentials.wrap.fill(0)}
    }
    suspend fun enable(c: Context,setup: Setup,email: String) = workerMutex.withLock {
        val s=store(c)
        val rootUri=NotesRepository(c).rootFolderUri().first()?.toString() ?: error("Choose a notes folder first")
        require(s.meta("root_uri").isEmpty() || s.meta("root_uri")==rootUri){"The previously linked notes folder differs. Relink that folder or use a separately reviewed new-vault reset. Local files are unchanged."}
        val oldOwner=s.meta("owner")
        require(oldOwner.isEmpty() || oldOwner==setup.owner && s.meta("deployment")==setup.bootstrap.getString("deployment_id") && s.meta("key_id")==setup.keyId){"Previously linked cloud differs. A reviewed backup/reset is required. Phone files are unchanged."}
        // Fail before changing the saved setup or consuming its in-memory key.
        try {WorkManager.getInstance(c.applicationContext)}catch(e:Exception){
            SyncHealth.pause(c);throw java.io.IOException(SyncHealth.MESSAGE,e)
        }catch(e:LinkageError){SyncHealth.pause(c);throw java.io.IOException(SyncHealth.MESSAGE,e)}
        val backup=NotesRepository(c).backupForSync()
        setup.recoveryCode?.let { code ->
            val rk=SyncCrypto.recoveryKey(code)
            val e=try {SyncCrypto.seal(rk,setup.keyId,setup.key,SyncCrypto.vaultAAD(setup.bootstrap.getString("deployment_id"),setup.owner,setup.keyId,"recovery"))}finally{rk.fill(0)}
            setup.api.rpc("rotate_recovery",JSONObject().put("p_envelope",e))
        }
        val state=setup.vault
        val secrets=JSONObject().put("session",setup.api.session).put("api_origin",setup.api.url).put("key",SyncCrypto.b64(setup.key)).put("owner",setup.owner).put("key_id",setup.keyId)
        SyncSecrets(c).save(secrets)
        s.setMeta("root_uri",rootUri)
        s.setMeta("owner",setup.owner);s.setMeta("deployment",setup.bootstrap.getString("deployment_id"));s.setMeta("key_id",setup.keyId)
        if(s.meta("epoch").isEmpty())s.setMeta("epoch",state.getString("epoch"))
        if(s.meta("device").isEmpty())s.setMeta("device",UUID.randomUUID().toString())
        SyncConnection.saveActive(c,setup.api.connection!!)
        prefs(c).edit().putString("email",email.trim())
            .putString("backup",backup).commit()
        // Snapshot and outbox construction occur off the UI thread, after verified backup and consent.
        SyncHealth.retry(c)
        activate(c) {schedule(c,periodic=true)}
        setup.key.fill(0);setup.recoveryCode=null
    }
    /** Scheduling failure preserves credentials/queue and leaves setup ready to retry. */
    internal fun activate(c: Context,enqueue: ()->Unit) {
        prefs(c).edit().putBoolean("enabled",true).putString("status","Saved on phone — pending initial upload").commit()
        try {enqueue()}catch(e:Exception) {
            val message="Background sync could not start. Your phone backup is saved. Try enabling sync again."
            prefs(c).edit().putBoolean("enabled",false).putString("status",message).commit()
            throw java.io.IOException(message,e)
        }
    }
    /** Explicit repair only: verified phone backup, then preserve both sides as conflicts.
     * This never replaces or deletes phone files and never accepts an empty server implicitly. */
    suspend fun repair(c: Context,workspace: Workspace = Workspace.PERSONAL) = workerMutex.withLock {
        val s=store(c,workspace);val prefs=prefs(c);val repo=NotesRepository(c,workspace)
        require(repo.rootFolderUri().first()?.toString()==s.meta("root_uri")){"Relink the original notes folder before repairing sync"}
        val backup=repo.backupForSync()
        val secret=SyncSecrets(c).read();val master=SyncCrypto.unb64(secret.getString("key"));val key=if(workspace==Workspace.WORK)SyncCrypto.expand(master,"workspace/work").also {master.fill(0)} else master
        try {
            val connection=SyncConnection.prepareSession(c,secret,s.meta("deployment"))
            val api=connection.api.also {it.workspace=workspace}
            api.refresh();require(api.session!!.getJSONObject("user").getString("id")==s.meta("owner")){"Cloud account differs"}
            secret.put("session",api.session).put("api_origin",api.url);SyncSecrets(c).save(secret)
            val state=api.vault();val vault=state.optJSONObject("vault") ?: error("Cloud vault missing. Re-provisioning requires a new reviewed link.")
            val b=connection.bootstrap
            require(b.getString("deployment_id")==s.meta("deployment") && vault.getString("key_id")==s.meta("key_id")){"Cloud identity/key differs; no phone files or sync metadata changed."}
            SyncConnection.saveActive(c,connection.service)
            val epoch=state.getString("epoch");val high=state.getLong("high_water")
            val remote=linkedMapOf<String,JSONObject>();var cursor=0L
            while(cursor<high) {
                val page=JSONObject(api.rpc("get_changes",JSONObject().put("p_epoch",epoch).put("p_after",cursor).put("p_limit",20)))
                val changes=page.getJSONArray("changes");require(changes.length()>0){"Incomplete cloud snapshot"}
                for(i in 0 until changes.length()) {
                    val r=changes.getJSONObject(i);require(r.getLong("seq")==cursor+1);cursor=r.getLong("seq")
                    if(cursor<=high)remote[r.getString("id")]=r
                }
            }
            while(!repo.reconcileForSync(s))kotlinx.coroutines.yield()
            // Preserve prior unresolved variants inside the verified recovery ZIP before resetting their queue bases.
            s.clearConflictsForRepair()
            for(record in s.records()) {
                val r=remote[record.id]
                if(r==null)s.resetBase(record.id) else {
                    val payload=SyncCrypto.openRecord(key,r,workspace.recordDeployment(s.meta("deployment")),s.meta("owner"),s.meta("key_id"))
                    val phone=JSONObject(record.content)
                    s.accept(record.id,record.local,r,payload,phone,record.deleted)
                    if(SyncPayload.canonical(payload)!=record.content||r.getBoolean("deleted")!=record.deleted)s.conflict(record.id,phone,record.deleted,r,payload)
                }
            }
            s.setMeta("epoch",epoch);s.setMeta("cursor","0");s.setMeta("floor","0")
            prefs.edit().putString("backup",backup).putString(if(workspace==Workspace.WORK)"work_status" else "status","Phone backup verified — cloud re-baseline approved; review conflicts").commit()
            schedule(c,periodic=true)
        }finally{key.fill(0)}
    }

    suspend fun resolve(c: Context,reviewed: JSONObject,choice: String,workspace: Workspace = Workspace.PERSONAL) = workerMutex.withLock {
        require(choice in setOf("local","remote","both"))
        val id=reviewed.getString("id")
        val s=store(c,workspace)
        val conflict=s.conflict(id) ?: error("This conflict is no longer pending.")
        val r=s.record(id) ?: error("Phone record unavailable. Both versions remain preserved.")
        if(s.needsConflictRefresh(conflict)) {
            schedule(c,continuation=true)
            error("Refreshing the cloud version. Wait for sync and review the comparison again.")
        }
        check(sameConflictVersion(reviewed,conflict)) { "Versions changed. Review the updated comparison before choosing." }
        check(r.local.removePrefix("note:") !in editing) { "Finish editing this record before resolving." }
        val remote=conflict.getJSONObject("remote");val rp=conflict.getJSONObject("remote_content")
        val phone=JSONObject(r.content);val repository=NotesRepository(c,workspace)
        if(choice=="remote") {
            val archived=JSONObject(phone.toString()).put("id",UUID.randomUUID().toString()).put("title",phone.getString("title")+" (discarded conflict)")
            val archivedLocal=repository.applySyncRecord(archived,true,null,null,s) ?: error("Cannot preserve discarded conflict")
            s.idFor(archivedLocal);s.capture(archivedLocal,archived,true)
            val expected=if(r.deleted && phone.getString("kind")=="task") null else r.content
            repository.applySyncRecord(rp,remote.getBoolean("deleted"),expected,r.local,s) { local ->
                // Commit the sidecar before releasing the repository lock. A later phone save
                // must be queued on top of this resolution, never overwritten by it.
                s.acceptReviewedConflict(reviewed,local,keepPhone=false)
            } ?: error("Finish editing this record before resolving")
        }else {
            if(choice=="both") {
                val copy=JSONObject(rp.toString()).put("id",UUID.randomUUID().toString()).put("title",rp.getString("title")+" (conflict copy)")
                val copyDeleted=remote.getBoolean("deleted") && rp.getString("kind")!="task"
                val local=repository.applySyncRecord(copy,copyDeleted,null,null,s) ?: error("Cannot save conflict copy")
                s.capture(local,copy,copyDeleted)
            }
            s.acceptReviewedConflict(reviewed,r.local,keepPhone=true)
        }
        localChanges.tryEmit(Unit);schedule(c,continuation=true)
    }
}

/** A resolution must apply to the same versions the user actually reviewed. */
internal fun sameConflictVersion(a: JSONObject, b: JSONObject): Boolean =
    a.getString("id")==b.getString("id") &&
        a.getBoolean("local_deleted")==b.getBoolean("local_deleted") &&
        SyncPayload.canonical(a.getJSONObject("local"))==SyncPayload.canonical(b.getJSONObject("local")) &&
        a.getJSONObject("remote").getLong("revision")==b.getJSONObject("remote").getLong("revision") &&
        a.getJSONObject("remote").getBoolean("deleted")==b.getJSONObject("remote").getBoolean("deleted") &&
        SyncPayload.canonical(a.getJSONObject("remote_content"))==SyncPayload.canonical(b.getJSONObject("remote_content"))
