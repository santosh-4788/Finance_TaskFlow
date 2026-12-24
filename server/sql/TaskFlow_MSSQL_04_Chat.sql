/* =====================================================================================================
   OneTask (database TaskFlow) - upgrade 04: Chat, audio calls and video calls
   Same features as Chat in MeetIQ (OneInsure Connect). ADDITIVE ONLY: new tables; no existing table, column or row is
   changed. Safe to run more than once. Select the target database before running (there is deliberately no USE here).

   MST_ChatUserPreference       availability, last seen, sounds, quiet hours (one row per person)
   TRN_ChatConversation         DIRECT (one per pair, directKey) or GROUP
   TRN_ChatParticipant          members + per-person state (role, read / delivered marks, pin, mute, archive)
   TRN_ChatMessage              TEXT / FILE / SYSTEM; clientMessageId makes retried sends idempotent
   TRN_ChatReaction, TRN_ChatFile, TRN_ChatMention, TRN_ChatSaved, TRN_ChatPinned, TRN_ChatFavourite, TRN_ChatScheduled
   TRN_ChatCall, TRN_ChatCallParticipant   call metadata only: calls are never recorded
   ===================================================================================================== */
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
BEGIN TRANSACTION;

IF OBJECT_ID(N'dbo.MST_ChatUserPreference') IS NULL
CREATE TABLE dbo.MST_ChatUserPreference (
    userId INT NOT NULL CONSTRAINT PK_MST_ChatUserPreference PRIMARY KEY CONSTRAINT FK_ChatPref_User REFERENCES dbo.MST_User (id),
    availability VARCHAR(20) NOT NULL CONSTRAINT DF_ChatPref_availability DEFAULT 'AVAILABLE'
        CONSTRAINT CK_ChatPref_availability CHECK (availability IN ('AVAILABLE','BUSY','DND','AWAY','BRB','APPEAR_OFFLINE')),
    showLastSeen BIT NOT NULL CONSTRAINT DF_ChatPref_showLastSeen DEFAULT 1,
    soundsOn BIT NOT NULL CONSTRAINT DF_ChatPref_soundsOn DEFAULT 1,
    lastSeenAt DATETIME2(3) NULL,
    quietEnabled BIT NOT NULL CONSTRAINT DF_ChatPref_quietEnabled DEFAULT 0,
    quietStart CHAR(5) NOT NULL CONSTRAINT DF_ChatPref_quietStart DEFAULT '22:00',
    quietEnd CHAR(5) NOT NULL CONSTRAINT DF_ChatPref_quietEnd DEFAULT '07:00',
    quietDays INT NOT NULL CONSTRAINT DF_ChatPref_quietDays DEFAULT 127 CONSTRAINT CK_ChatPref_quietDays CHECK (quietDays BETWEEN 0 AND 127),
    quietCallPolicy VARCHAR(10) NOT NULL CONSTRAINT DF_ChatPref_quietCallPolicy DEFAULT 'SILENT' CONSTRAINT CK_ChatPref_quietCallPolicy CHECK (quietCallPolicy IN ('RING','SILENT')),
    quietAllowMentions BIT NOT NULL CONSTRAINT DF_ChatPref_quietAllowMentions DEFAULT 1,
    quietAllowUrgent BIT NOT NULL CONSTRAINT DF_ChatPref_quietAllowUrgent DEFAULT 1
);

IF OBJECT_ID(N'dbo.TRN_ChatConversation') IS NULL
BEGIN
    CREATE TABLE dbo.TRN_ChatConversation (
        id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TRN_ChatConversation PRIMARY KEY,
        publicId UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_ChatConv_publicId DEFAULT NEWID() CONSTRAINT UQ_ChatConv_publicId UNIQUE,
        type VARCHAR(6) NOT NULL CONSTRAINT CK_ChatConv_type CHECK (type IN ('DIRECT','GROUP')),
        directKey VARCHAR(41) NULL,
        name NVARCHAR(80) NULL,
        description NVARCHAR(500) NULL,
        imageFileId INT NULL,
        createdById INT NOT NULL CONSTRAINT FK_ChatConv_CreatedBy REFERENCES dbo.MST_User (id),
        createdAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatConv_createdAt DEFAULT SYSUTCDATETIME(),
        lastMessageId INT NULL,
        lastMessageAt DATETIME2(3) NULL,
        CONSTRAINT CK_ChatConv_shape CHECK ((type = 'DIRECT' AND directKey IS NOT NULL) OR (type = 'GROUP' AND directKey IS NULL AND name IS NOT NULL))
    );
    CREATE UNIQUE INDEX UX_ChatConv_directKey ON dbo.TRN_ChatConversation (directKey) WHERE directKey IS NOT NULL;
END;

IF OBJECT_ID(N'dbo.TRN_ChatParticipant') IS NULL
BEGIN
    CREATE TABLE dbo.TRN_ChatParticipant (
        conversationId INT NOT NULL CONSTRAINT FK_ChatPart_Conv REFERENCES dbo.TRN_ChatConversation (id),
        userId INT NOT NULL CONSTRAINT FK_ChatPart_User REFERENCES dbo.MST_User (id),
        role VARCHAR(6) NOT NULL CONSTRAINT DF_ChatPart_role DEFAULT 'MEMBER' CONSTRAINT CK_ChatPart_role CHECK (role IN ('ADMIN','MEMBER')),
        joinedAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatPart_joinedAt DEFAULT SYSUTCDATETIME(),
        leftAt DATETIME2(3) NULL,
        addedById INT NULL,
        visibleFrom INT NOT NULL CONSTRAINT DF_ChatPart_visibleFrom DEFAULT 0, -- people added later see messages from then on
        lastRead INT NOT NULL CONSTRAINT DF_ChatPart_lastRead DEFAULT 0,
        lastDelivered INT NOT NULL CONSTRAINT DF_ChatPart_lastDelivered DEFAULT 0,
        isPinned BIT NOT NULL CONSTRAINT DF_ChatPart_isPinned DEFAULT 0,
        mutedUntil DATETIME2(3) NULL,
        isArchived BIT NOT NULL CONSTRAINT DF_ChatPart_isArchived DEFAULT 0,
        markedUnread BIT NOT NULL CONSTRAINT DF_ChatPart_markedUnread DEFAULT 0,
        CONSTRAINT PK_TRN_ChatParticipant PRIMARY KEY (conversationId, userId)
    );
    CREATE INDEX IX_ChatPart_user ON dbo.TRN_ChatParticipant (userId, leftAt) INCLUDE (lastRead, visibleFrom);
END;

IF OBJECT_ID(N'dbo.TRN_ChatMessage') IS NULL
BEGIN
    CREATE TABLE dbo.TRN_ChatMessage (
        id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TRN_ChatMessage PRIMARY KEY,
        publicId UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_ChatMsg_publicId DEFAULT NEWID() CONSTRAINT UQ_ChatMsg_publicId UNIQUE,
        conversationId INT NOT NULL CONSTRAINT FK_ChatMsg_Conv REFERENCES dbo.TRN_ChatConversation (id),
        senderId INT NULL CONSTRAINT FK_ChatMsg_Sender REFERENCES dbo.MST_User (id),
        clientMessageId UNIQUEIDENTIFIER NULL,
        kind VARCHAR(6) NOT NULL CONSTRAINT CK_ChatMsg_kind CHECK (kind IN ('TEXT','FILE','SYSTEM')),
        body NVARCHAR(4000) NULL,
        replyToId INT NULL CONSTRAINT FK_ChatMsg_Reply REFERENCES dbo.TRN_ChatMessage (id),
        isForwarded BIT NOT NULL CONSTRAINT DF_ChatMsg_isForwarded DEFAULT 0,
        createdAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatMsg_createdAt DEFAULT SYSUTCDATETIME(),
        editedAt DATETIME2(3) NULL,
        deletedAt DATETIME2(3) NULL,
        CONSTRAINT CK_ChatMsg_sender CHECK ((kind = 'SYSTEM' AND senderId IS NULL) OR (kind <> 'SYSTEM' AND senderId IS NOT NULL))
    );
    CREATE INDEX IX_ChatMsg_conv ON dbo.TRN_ChatMessage (conversationId, id DESC) INCLUDE (senderId, kind, deletedAt);
    CREATE UNIQUE INDEX UX_ChatMsg_client ON dbo.TRN_ChatMessage (senderId, clientMessageId) WHERE clientMessageId IS NOT NULL;
END;

IF OBJECT_ID(N'dbo.TRN_ChatReaction') IS NULL
CREATE TABLE dbo.TRN_ChatReaction (
    messageId INT NOT NULL CONSTRAINT FK_ChatReact_Msg REFERENCES dbo.TRN_ChatMessage (id),
    userId INT NOT NULL CONSTRAINT FK_ChatReact_User REFERENCES dbo.MST_User (id),
    -- Binary collation: the default collation treats many different emoji as equal.
    emoji NVARCHAR(16) COLLATE Latin1_General_BIN2 NOT NULL,
    createdAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatReact_createdAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_TRN_ChatReaction PRIMARY KEY (messageId, userId, emoji)
);

IF OBJECT_ID(N'dbo.TRN_ChatFile') IS NULL
BEGIN
    CREATE TABLE dbo.TRN_ChatFile (
        id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TRN_ChatFile PRIMARY KEY,
        publicId UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_ChatFile_publicId DEFAULT NEWID() CONSTRAINT UQ_ChatFile_publicId UNIQUE,
        conversationId INT NOT NULL CONSTRAINT FK_ChatFile_Conv REFERENCES dbo.TRN_ChatConversation (id),
        messageId INT NULL CONSTRAINT FK_ChatFile_Msg REFERENCES dbo.TRN_ChatMessage (id),
        uploadedById INT NOT NULL CONSTRAINT FK_ChatFile_User REFERENCES dbo.MST_User (id),
        originalName NVARCHAR(200) NOT NULL,
        extension VARCHAR(10) NOT NULL,
        size INT NOT NULL,
        storageKey VARCHAR(80) NOT NULL, -- random name on disk, never sent to clients
        scanStatus VARCHAR(8) NOT NULL CONSTRAINT DF_ChatFile_scanStatus DEFAULT 'PENDING' CONSTRAINT CK_ChatFile_scanStatus CHECK (scanStatus IN ('PENDING','CLEAN','BLOCKED','ERROR')),
        scanAttempts INT NOT NULL CONSTRAINT DF_ChatFile_scanAttempts DEFAULT 0,
        createdAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatFile_createdAt DEFAULT SYSUTCDATETIME(),
        deletedAt DATETIME2(3) NULL
    );
    CREATE INDEX IX_ChatFile_msg ON dbo.TRN_ChatFile (messageId);
    CREATE INDEX IX_ChatFile_key ON dbo.TRN_ChatFile (storageKey);
    CREATE INDEX IX_ChatFile_pending ON dbo.TRN_ChatFile (id) WHERE scanStatus = 'PENDING';
    ALTER TABLE dbo.TRN_ChatConversation ADD CONSTRAINT FK_ChatConv_Image FOREIGN KEY (imageFileId) REFERENCES dbo.TRN_ChatFile (id);
END;

IF OBJECT_ID(N'dbo.TRN_ChatMention') IS NULL
BEGIN
    CREATE TABLE dbo.TRN_ChatMention (
        id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TRN_ChatMention PRIMARY KEY,
        messageId INT NOT NULL CONSTRAINT FK_ChatMention_Msg REFERENCES dbo.TRN_ChatMessage (id),
        userId INT NULL CONSTRAINT FK_ChatMention_User REFERENCES dbo.MST_User (id), -- NULL = everyone
        CONSTRAINT UQ_ChatMention UNIQUE (messageId, userId)
    );
    CREATE INDEX IX_ChatMention_user ON dbo.TRN_ChatMention (userId, messageId);
END;

IF OBJECT_ID(N'dbo.TRN_ChatSaved') IS NULL
CREATE TABLE dbo.TRN_ChatSaved (
    id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TRN_ChatSaved PRIMARY KEY,
    userId INT NOT NULL CONSTRAINT FK_ChatSaved_User REFERENCES dbo.MST_User (id),
    messageId INT NOT NULL CONSTRAINT FK_ChatSaved_Msg REFERENCES dbo.TRN_ChatMessage (id),
    savedAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatSaved_savedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_ChatSaved UNIQUE (userId, messageId)
);

IF OBJECT_ID(N'dbo.TRN_ChatPinned') IS NULL
CREATE TABLE dbo.TRN_ChatPinned (
    id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TRN_ChatPinned PRIMARY KEY,
    conversationId INT NOT NULL CONSTRAINT FK_ChatPinned_Conv REFERENCES dbo.TRN_ChatConversation (id),
    messageId INT NOT NULL CONSTRAINT FK_ChatPinned_Msg REFERENCES dbo.TRN_ChatMessage (id) CONSTRAINT UQ_ChatPinned_msg UNIQUE,
    pinnedById INT NOT NULL CONSTRAINT FK_ChatPinned_User REFERENCES dbo.MST_User (id),
    pinnedAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatPinned_pinnedAt DEFAULT SYSUTCDATETIME()
);

IF OBJECT_ID(N'dbo.TRN_ChatFavourite') IS NULL
CREATE TABLE dbo.TRN_ChatFavourite (
    userId INT NOT NULL CONSTRAINT FK_ChatFav_User REFERENCES dbo.MST_User (id),
    favouriteUserId INT NOT NULL CONSTRAINT FK_ChatFav_Fav REFERENCES dbo.MST_User (id),
    sortOrder INT NOT NULL CONSTRAINT DF_ChatFav_sortOrder DEFAULT 0,
    CONSTRAINT PK_TRN_ChatFavourite PRIMARY KEY (userId, favouriteUserId),
    CONSTRAINT CK_ChatFav_notSelf CHECK (userId <> favouriteUserId)
);

IF OBJECT_ID(N'dbo.TRN_ChatScheduled') IS NULL
BEGIN
    CREATE TABLE dbo.TRN_ChatScheduled (
        id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TRN_ChatScheduled PRIMARY KEY,
        publicId UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_ChatSched_publicId DEFAULT NEWID() CONSTRAINT UQ_ChatSched_publicId UNIQUE,
        conversationId INT NOT NULL CONSTRAINT FK_ChatSched_Conv REFERENCES dbo.TRN_ChatConversation (id),
        senderId INT NOT NULL CONSTRAINT FK_ChatSched_Sender REFERENCES dbo.MST_User (id),
        body NVARCHAR(4000) NOT NULL,
        replyToId INT NULL CONSTRAINT FK_ChatSched_Reply REFERENCES dbo.TRN_ChatMessage (id),
        sendAt DATETIME2(3) NOT NULL,
        state VARCHAR(9) NOT NULL CONSTRAINT DF_ChatSched_state DEFAULT 'PENDING' CONSTRAINT CK_ChatSched_state CHECK (state IN ('PENDING','SENDING','SENT','CANCELLED','FAILED')),
        sentMessageId INT NULL CONSTRAINT FK_ChatSched_Sent REFERENCES dbo.TRN_ChatMessage (id),
        failureReason NVARCHAR(200) NULL,
        createdAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatSched_createdAt DEFAULT SYSUTCDATETIME(),
        updatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatSched_updatedAt DEFAULT SYSUTCDATETIME()
    );
    CREATE INDEX IX_ChatSched_due ON dbo.TRN_ChatScheduled (state, sendAt);
    CREATE INDEX IX_ChatSched_sender ON dbo.TRN_ChatScheduled (senderId, state, sendAt);
END;

IF OBJECT_ID(N'dbo.TRN_ChatCall') IS NULL
BEGIN
    CREATE TABLE dbo.TRN_ChatCall (
        id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TRN_ChatCall PRIMARY KEY,
        publicId UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_ChatCall_publicId DEFAULT NEWID() CONSTRAINT UQ_ChatCall_publicId UNIQUE,
        conversationId INT NOT NULL CONSTRAINT FK_ChatCall_Conv REFERENCES dbo.TRN_ChatConversation (id),
        type VARCHAR(6) NOT NULL CONSTRAINT CK_ChatCall_type CHECK (type IN ('DIRECT','GROUP')),
        media VARCHAR(5) NOT NULL CONSTRAINT DF_ChatCall_media DEFAULT 'AUDIO' CONSTRAINT CK_ChatCall_media CHECK (media IN ('AUDIO','VIDEO')),
        startedById INT NOT NULL CONSTRAINT FK_ChatCall_User REFERENCES dbo.MST_User (id),
        roomName VARCHAR(64) NOT NULL CONSTRAINT UQ_ChatCall_room UNIQUE,
        status VARCHAR(9) NOT NULL CONSTRAINT DF_ChatCall_status DEFAULT 'RINGING' CONSTRAINT CK_ChatCall_status CHECK (status IN ('RINGING','ACTIVE','ENDED','MISSED','DECLINED','FAILED')),
        createdAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatCall_createdAt DEFAULT SYSUTCDATETIME(),
        answeredAt DATETIME2(3) NULL,
        endedAt DATETIME2(3) NULL,
        endReason VARCHAR(30) NULL
    );
    CREATE INDEX IX_ChatCall_open ON dbo.TRN_ChatCall (id) WHERE status IN ('RINGING','ACTIVE');
END;

IF OBJECT_ID(N'dbo.TRN_ChatCallParticipant') IS NULL
BEGIN
    CREATE TABLE dbo.TRN_ChatCallParticipant (
        callId INT NOT NULL CONSTRAINT FK_ChatCallPart_Call REFERENCES dbo.TRN_ChatCall (id),
        userId INT NOT NULL CONSTRAINT FK_ChatCallPart_User REFERENCES dbo.MST_User (id),
        state VARCHAR(9) NOT NULL CONSTRAINT CK_ChatCallPart_state CHECK (state IN ('RINGING','ACCEPTED','DECLINED','MISSED','BUSY','LEFT','CANCELLED')),
        invitedAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatCallPart_invitedAt DEFAULT SYSUTCDATETIME(),
        answeredAt DATETIME2(3) NULL,
        joinedAt DATETIME2(3) NULL,
        lastConnectedAt DATETIME2(3) NULL,
        leftAt DATETIME2(3) NULL,
        CONSTRAINT PK_TRN_ChatCallParticipant PRIMARY KEY (callId, userId)
    );
    CREATE INDEX IX_ChatCallPart_user ON dbo.TRN_ChatCallParticipant (userId, callId DESC) INCLUDE (state);
END;

COMMIT TRANSACTION;
