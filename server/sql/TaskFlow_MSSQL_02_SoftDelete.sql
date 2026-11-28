/* =====================================================================================================
   TaskFlow - upgrade 02: soft delete for tasks and projects
   Run this on the TaskFlow database you already created with TaskFlow_MSSQL.sql.
   (A fresh install from the updated TaskFlow_MSSQL.sql already includes everything below.)

   What it does
     * TRN_Task and MST_Project get  isActive BIT (1 = active, 0 = deleted), deletedAt, deletedById.
     * TRN_TaskInstance gets isActive (0 when its task was deleted).
     * Every stored procedure is updated to show active rows only, plus:
         SP_TRN_Task_Delete     @TaskId, @ActorId     - soft-deletes a task (isActive = 0)
         SP_MST_Project_Delete  @ProjectId, @ActorId  - soft-deletes a project (isActive = 0)
         SP_RPT_Deleted_Items                         - lists deleted tasks and projects
   Safe to run more than once.
   ===================================================================================================== */

USE [TaskFlow];
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF COL_LENGTH(N'dbo.TRN_Task', N'isActive') IS NULL ALTER TABLE [dbo].[TRN_Task] ADD [isActive] BIT NOT NULL CONSTRAINT [TRN_Task_isActive_df] DEFAULT 1;
IF COL_LENGTH(N'dbo.TRN_Task', N'deletedAt') IS NULL ALTER TABLE [dbo].[TRN_Task] ADD [deletedAt] DATETIME2 NULL;
IF COL_LENGTH(N'dbo.TRN_Task', N'deletedById') IS NULL ALTER TABLE [dbo].[TRN_Task] ADD [deletedById] INT NULL;
IF COL_LENGTH(N'dbo.MST_Project', N'isActive') IS NULL ALTER TABLE [dbo].[MST_Project] ADD [isActive] BIT NOT NULL CONSTRAINT [MST_Project_isActive_df] DEFAULT 1;
IF COL_LENGTH(N'dbo.MST_Project', N'deletedAt') IS NULL ALTER TABLE [dbo].[MST_Project] ADD [deletedAt] DATETIME2 NULL;
IF COL_LENGTH(N'dbo.MST_Project', N'deletedById') IS NULL ALTER TABLE [dbo].[MST_Project] ADD [deletedById] INT NULL;
IF COL_LENGTH(N'dbo.TRN_TaskInstance', N'isActive') IS NULL ALTER TABLE [dbo].[TRN_TaskInstance] ADD [isActive] BIT NOT NULL CONSTRAINT [TRN_TaskInstance_isActive_df] DEFAULT 1;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'TRN_Task_isActive_idx' AND object_id = OBJECT_ID(N'dbo.TRN_Task')) CREATE NONCLUSTERED INDEX [TRN_Task_isActive_idx] ON [dbo].[TRN_Task]([isActive]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'MST_Project_isActive_idx' AND object_id = OBJECT_ID(N'dbo.MST_Project')) CREATE NONCLUSTERED INDEX [MST_Project_isActive_idx] ON [dbo].[MST_Project]([isActive]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'TRN_TaskInstance_isActive_idx' AND object_id = OBJECT_ID(N'dbo.TRN_TaskInstance')) CREATE NONCLUSTERED INDEX [TRN_TaskInstance_isActive_idx] ON [dbo].[TRN_TaskInstance]([isActive]);
GO

/* =====================================================================================================
   STORED PROCEDURES
   Status groups used below:
     open      = ASSIGNED, IN_PROGRESS, RETURNED, REOPENED
     finished  = COMPLETED, APPROVED, DISPOSED
   Dates: scheduledDate / loggedOn are 'YYYY-MM-DD' text in the organisation time zone; dueAt etc. are UTC.
   List parameters such as @Status take a comma-separated list, e.g. 'ASSIGNED,IN_PROGRESS'.
   Soft delete: deleted tasks, their work items and deleted projects keep their rows with isActive = 0;
   every procedure below shows active rows only.
   ===================================================================================================== */

/* ----------------------------------------------- Masters ----------------------------------------------- */

CREATE OR ALTER PROCEDURE [dbo].[SP_MST_Department_List]
    @IncludeInactive BIT = 0
AS
BEGIN
    SET NOCOUNT ON;
    SELECT d.[id], d.[name], d.[isActive], d.[createdAt],
           (SELECT COUNT(*) FROM [dbo].[MST_User] u WHERE u.[departmentId] = d.[id] AND u.[isActive] = 1) AS activeUsers,
           (SELECT COUNT(*) FROM [dbo].[MST_Team] t WHERE t.[departmentId] = d.[id] AND t.[isActive] = 1) AS activeTeams
    FROM [dbo].[MST_Department] d
    WHERE @IncludeInactive = 1 OR d.[isActive] = 1
    ORDER BY d.[name];
END
GO

CREATE OR ALTER PROCEDURE [dbo].[SP_MST_Department_Save]
    @Id INT = NULL,
    @Name NVARCHAR(400),
    @IsActive BIT = 1
AS
BEGIN
    SET NOCOUNT ON;
    IF @Id IS NULL
    BEGIN
        INSERT INTO [dbo].[MST_Department] ([name], [isActive]) VALUES (LTRIM(RTRIM(@Name)), @IsActive);
        SET @Id = SCOPE_IDENTITY();
    END
    ELSE
        UPDATE [dbo].[MST_Department] SET [name] = LTRIM(RTRIM(@Name)), [isActive] = @IsActive WHERE [id] = @Id;
    SELECT @Id AS id;
END
GO

CREATE OR ALTER PROCEDURE [dbo].[SP_MST_Team_List]
    @DepartmentId INT = NULL,
    @IncludeInactive BIT = 0
AS
BEGIN
    SET NOCOUNT ON;
    SELECT t.[id], t.[name], t.[departmentId], d.[name] AS departmentName, t.[isActive]
    FROM [dbo].[MST_Team] t
    JOIN [dbo].[MST_Department] d ON d.[id] = t.[departmentId]
    WHERE (@DepartmentId IS NULL OR t.[departmentId] = @DepartmentId)
      AND (@IncludeInactive = 1 OR t.[isActive] = 1)
    ORDER BY d.[name], t.[name];
END
GO

CREATE OR ALTER PROCEDURE [dbo].[SP_MST_Team_Save]
    @Id INT = NULL,
    @Name NVARCHAR(400),
    @DepartmentId INT,
    @IsActive BIT = 1
AS
BEGIN
    SET NOCOUNT ON;
    IF @Id IS NULL
    BEGIN
        INSERT INTO [dbo].[MST_Team] ([name], [departmentId], [isActive]) VALUES (LTRIM(RTRIM(@Name)), @DepartmentId, @IsActive);
        SET @Id = SCOPE_IDENTITY();
    END
    ELSE
        UPDATE [dbo].[MST_Team] SET [name] = LTRIM(RTRIM(@Name)), [departmentId] = @DepartmentId, [isActive] = @IsActive WHERE [id] = @Id;
    SELECT @Id AS id;
END
GO

CREATE OR ALTER PROCEDURE [dbo].[SP_MST_Category_List]
    @IncludeInactive BIT = 0
AS
BEGIN
    SET NOCOUNT ON;
    SELECT c.[id], c.[name], c.[isActive],
           (SELECT COUNT(*) FROM [dbo].[TRN_Task] k WHERE k.[categoryId] = c.[id] AND k.[isActive] = 1) AS tasks
    FROM [dbo].[MST_Category] c
    WHERE @IncludeInactive = 1 OR c.[isActive] = 1
    ORDER BY c.[name];
END
GO

CREATE OR ALTER PROCEDURE [dbo].[SP_MST_Category_Save]
    @Id INT = NULL,
    @Name NVARCHAR(400),
    @IsActive BIT = 1
AS
BEGIN
    SET NOCOUNT ON;
    IF @Id IS NULL
    BEGIN
        INSERT INTO [dbo].[MST_Category] ([name], [isActive]) VALUES (LTRIM(RTRIM(@Name)), @IsActive);
        SET @Id = SCOPE_IDENTITY();
    END
    ELSE
        UPDATE [dbo].[MST_Category] SET [name] = LTRIM(RTRIM(@Name)), [isActive] = @IsActive WHERE [id] = @Id;
    SELECT @Id AS id;
END
GO

-- Users without the password hash.
CREATE OR ALTER PROCEDURE [dbo].[SP_MST_User_List]
    @DepartmentId INT = NULL,
    @Role NVARCHAR(32) = NULL,
    @Search NVARCHAR(200) = NULL,
    @IncludeInactive BIT = 0
AS
BEGIN
    SET NOCOUNT ON;
    SELECT u.[id], u.[employeeCode], u.[name], u.[email], u.[designation], u.[role], u.[isActive],
           u.[departmentId], d.[name] AS departmentName, u.[teamId], t.[name] AS teamName,
           u.[managerId], m.[name] AS managerName, u.[canAssign], u.[canAssignCrossDept],
           u.[lastLoginAt], u.[lockedUntil], u.[createdAt]
    FROM [dbo].[MST_User] u
    LEFT JOIN [dbo].[MST_Department] d ON d.[id] = u.[departmentId]
    LEFT JOIN [dbo].[MST_Team] t ON t.[id] = u.[teamId]
    LEFT JOIN [dbo].[MST_User] m ON m.[id] = u.[managerId]
    WHERE (@DepartmentId IS NULL OR u.[departmentId] = @DepartmentId)
      AND (@Role IS NULL OR u.[role] = @Role)
      AND (@IncludeInactive = 1 OR u.[isActive] = 1)
      AND (@Search IS NULL OR u.[name] LIKE N'%' + @Search + N'%' OR u.[email] LIKE N'%' + @Search + N'%' OR u.[employeeCode] LIKE N'%' + @Search + N'%')
    ORDER BY u.[name];
END
GO

CREATE OR ALTER PROCEDURE [dbo].[SP_MST_User_GetById]
    @UserId INT
AS
BEGIN
    SET NOCOUNT ON;
    SELECT u.[id], u.[employeeCode], u.[name], u.[email], u.[designation], u.[role], u.[isActive],
           u.[departmentId], d.[name] AS departmentName, u.[teamId], t.[name] AS teamName,
           u.[managerId], m.[name] AS managerName, u.[canAssign], u.[canAssignCrossDept],
           u.[mustChangePassword], u.[failedLogins], u.[lockedUntil], u.[lastLoginAt], u.[createdAt], u.[updatedAt]
    FROM [dbo].[MST_User] u
    LEFT JOIN [dbo].[MST_Department] d ON d.[id] = u.[departmentId]
    LEFT JOIN [dbo].[MST_Team] t ON t.[id] = u.[teamId]
    LEFT JOIN [dbo].[MST_User] m ON m.[id] = u.[managerId]
    WHERE u.[id] = @UserId;

    -- Direct reports
    SELECT r.[id], r.[name], r.[designation], r.[role], r.[isActive]
    FROM [dbo].[MST_User] r WHERE r.[managerId] = @UserId ORDER BY r.[name];
END
GO

-- Activate / deactivate a user and record it in the audit log.
CREATE OR ALTER PROCEDURE [dbo].[SP_MST_User_SetActive]
    @UserId INT,
    @IsActive BIT,
    @ActorId INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    BEGIN TRY
    BEGIN TRAN;
        UPDATE [dbo].[MST_User] SET [isActive] = @IsActive, [updatedAt] = SYSUTCDATETIME() WHERE [id] = @UserId;
        IF @@ROWCOUNT = 0 THROW 50001, N'User not found.', 1;
        IF @IsActive = 0 DELETE FROM [dbo].[TRN_Session] WHERE [userId] = @UserId;
        INSERT INTO [dbo].[TRN_AuditLog] ([actorId], [action], [entityType], [entityId], [details])
        VALUES (@ActorId, CASE WHEN @IsActive = 1 THEN N'user.activate' ELSE N'user.deactivate' END, N'User', CAST(@UserId AS NVARCHAR(20)), N'{}');
    COMMIT;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK;
        THROW;
    END CATCH;
END
GO

-- Projects visible to a user (owner or member); all projects when @UserId is NULL.
CREATE OR ALTER PROCEDURE [dbo].[SP_MST_Project_List]
    @UserId INT = NULL,
    @IncludeArchived BIT = 0
AS
BEGIN
    SET NOCOUNT ON;
    SELECT p.[id], p.[name], p.[icon], p.[color], p.[status], p.[description], p.[startDate], p.[endDate], p.[archived],
           p.[ownerId], o.[name] AS ownerName,
           (SELECT COUNT(*) FROM [dbo].[MST_ProjectMember] pm WHERE pm.[projectId] = p.[id]) AS members,
           (SELECT COUNT(*) FROM [dbo].[TRN_Task] k WHERE k.[projectId] = p.[id] AND k.[state] <> N'CANCELLED' AND k.[isActive] = 1) AS tasks,
           p.[createdAt], p.[updatedAt]
    FROM [dbo].[MST_Project] p
    JOIN [dbo].[MST_User] o ON o.[id] = p.[ownerId]
    WHERE p.[isActive] = 1
      AND (@IncludeArchived = 1 OR p.[archived] = 0)
      AND (@UserId IS NULL OR p.[ownerId] = @UserId
           OR EXISTS (SELECT 1 FROM [dbo].[MST_ProjectMember] pm WHERE pm.[projectId] = p.[id] AND pm.[userId] = @UserId))
    ORDER BY p.[name];
END
GO

-- Work-item progress per project.
CREATE OR ALTER PROCEDURE [dbo].[SP_MST_Project_Summary]
    @ProjectId INT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SELECT p.[id] AS projectId, p.[name] AS projectName, p.[status],
           COUNT(i.[id]) AS workItems,
           SUM(CASE WHEN i.[status] IN (N'ASSIGNED', N'IN_PROGRESS', N'RETURNED', N'REOPENED') THEN 1 ELSE 0 END) AS [open],
           SUM(CASE WHEN i.[status] = N'PENDING_REVIEW' THEN 1 ELSE 0 END) AS pendingReview,
           SUM(CASE WHEN i.[status] IN (N'COMPLETED', N'APPROVED', N'DISPOSED') THEN 1 ELSE 0 END) AS finished,
           SUM(CASE WHEN i.[status] IN (N'ASSIGNED', N'IN_PROGRESS', N'RETURNED', N'REOPENED') AND i.[dueAt] < SYSUTCDATETIME() THEN 1 ELSE 0 END) AS overdue,
           CAST(100.0 * SUM(CASE WHEN i.[status] IN (N'COMPLETED', N'APPROVED', N'DISPOSED') THEN 1 ELSE 0 END)
                / NULLIF(SUM(CASE WHEN i.[status] NOT IN (N'CANCELLED', N'SKIPPED') THEN 1 ELSE 0 END), 0) AS DECIMAL(5, 1)) AS completionPct
    FROM [dbo].[MST_Project] p
    LEFT JOIN [dbo].[TRN_Task] k ON k.[projectId] = p.[id] AND k.[isActive] = 1
    LEFT JOIN [dbo].[TRN_TaskInstance] i ON i.[taskId] = k.[id] AND i.[isActive] = 1
    WHERE p.[isActive] = 1 AND (@ProjectId IS NULL OR p.[id] = @ProjectId)
    GROUP BY p.[id], p.[name], p.[status]
    ORDER BY p.[name];
END
GO

CREATE OR ALTER PROCEDURE [dbo].[SP_MST_Setting_Get]
    @Key NVARCHAR(400) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SELECT [key], [value] FROM [dbo].[MST_Setting] WHERE @Key IS NULL OR [key] = @Key ORDER BY [key];
END
GO

CREATE OR ALTER PROCEDURE [dbo].[SP_MST_Setting_Save]
    @Key NVARCHAR(400),
    @Value NVARCHAR(MAX)   -- JSON text
AS
BEGIN
    SET NOCOUNT ON;
    IF EXISTS (SELECT 1 FROM [dbo].[MST_Setting] WHERE [key] = @Key)
        UPDATE [dbo].[MST_Setting] SET [value] = @Value WHERE [key] = @Key;
    ELSE
        INSERT INTO [dbo].[MST_Setting] ([key], [value]) VALUES (@Key, @Value);
END
GO

/* --------------------------------------------- Transactions -------------------------------------------- */

-- Work items assigned to a user, optionally filtered by status list and scheduled-date range.
CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_Task_GetMyWork]
    @UserId INT,
    @Status NVARCHAR(400) = NULL,
    @FromDate DATE = NULL,
    @ToDate DATE = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SELECT i.[id] AS instanceId, N'TI-' + RIGHT(N'000000' + CAST(i.[id] AS NVARCHAR(10)), 6) AS workItemNo,
           i.[taskId], N'TSK-' + RIGHT(N'000000' + CAST(i.[taskId] AS NVARCHAR(10)), 6) AS taskNo,
           i.[title], i.[priority], i.[status], i.[scheduledDate], i.[startAt], i.[dueAt],
           CAST(CASE WHEN i.[status] IN (N'ASSIGNED', N'IN_PROGRESS', N'RETURNED', N'REOPENED') AND i.[dueAt] < SYSUTCDATETIME() THEN 1 ELSE 0 END AS BIT) AS isOverdue,
           k.[type], p.[name] AS projectName, c.[name] AS categoryName, cr.[name] AS assignedBy
    FROM [dbo].[TRN_TaskInstance] i
    JOIN [dbo].[TRN_Task] k ON k.[id] = i.[taskId]
    JOIN [dbo].[MST_User] cr ON cr.[id] = k.[createdById]
    LEFT JOIN [dbo].[MST_Project] p ON p.[id] = k.[projectId]
    LEFT JOIN [dbo].[MST_Category] c ON c.[id] = k.[categoryId]
    WHERE i.[isActive] = 1 AND i.[assigneeId] = @UserId
      AND (@Status IS NULL OR N',' + REPLACE(@Status, N' ', N'') + N',' LIKE N'%,' + i.[status] + N',%')
      AND (@FromDate IS NULL OR i.[scheduledDate] >= CONVERT(CHAR(10), @FromDate, 23))
      AND (@ToDate IS NULL OR i.[scheduledDate] <= CONVERT(CHAR(10), @ToDate, 23))
    ORDER BY i.[dueAt];
END
GO

-- Work items on tasks a user created (Assigned by me).
CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_Task_GetAssignedByMe]
    @UserId INT,
    @Status NVARCHAR(400) = NULL,
    @FromDate DATE = NULL,
    @ToDate DATE = NULL,
    @DepartmentId INT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SELECT i.[id] AS instanceId, i.[taskId], i.[title], i.[priority], i.[status], i.[scheduledDate], i.[dueAt],
           i.[assigneeId], a.[name] AS assigneeName, a.[departmentId],
           CAST(CASE WHEN i.[status] IN (N'ASSIGNED', N'IN_PROGRESS', N'RETURNED', N'REOPENED') AND i.[dueAt] < SYSUTCDATETIME() THEN 1 ELSE 0 END AS BIT) AS isOverdue,
           i.[completedAt], i.[approvedAt]
    FROM [dbo].[TRN_TaskInstance] i
    JOIN [dbo].[TRN_Task] k ON k.[id] = i.[taskId]
    JOIN [dbo].[MST_User] a ON a.[id] = i.[assigneeId]
    WHERE i.[isActive] = 1 AND k.[createdById] = @UserId
      AND (@Status IS NULL OR N',' + REPLACE(@Status, N' ', N'') + N',' LIKE N'%,' + i.[status] + N',%')
      AND (@FromDate IS NULL OR i.[scheduledDate] >= CONVERT(CHAR(10), @FromDate, 23))
      AND (@ToDate IS NULL OR i.[scheduledDate] <= CONVERT(CHAR(10), @ToDate, 23))
      AND (@DepartmentId IS NULL OR a.[departmentId] = @DepartmentId)
    ORDER BY i.[dueAt];
END
GO

-- Open work items past their due time.
CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_Task_GetOverdue]
    @DepartmentId INT = NULL,
    @AssigneeId INT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SELECT i.[id] AS instanceId, i.[taskId], i.[title], i.[priority], i.[status], i.[dueAt],
           DATEDIFF(HOUR, i.[dueAt], SYSUTCDATETIME()) AS hoursOverdue,
           i.[assigneeId], a.[name] AS assigneeName, d.[name] AS departmentName, cr.[name] AS assignedBy
    FROM [dbo].[TRN_TaskInstance] i
    JOIN [dbo].[TRN_Task] k ON k.[id] = i.[taskId]
    JOIN [dbo].[MST_User] a ON a.[id] = i.[assigneeId]
    JOIN [dbo].[MST_User] cr ON cr.[id] = k.[createdById]
    LEFT JOIN [dbo].[MST_Department] d ON d.[id] = a.[departmentId]
    WHERE i.[isActive] = 1 AND i.[status] IN (N'ASSIGNED', N'IN_PROGRESS', N'RETURNED', N'REOPENED')
      AND i.[dueAt] < SYSUTCDATETIME()
      AND (@DepartmentId IS NULL OR a.[departmentId] = @DepartmentId)
      AND (@AssigneeId IS NULL OR i.[assigneeId] = @AssigneeId)
    ORDER BY i.[dueAt];
END
GO

-- Work items waiting for review by the task creator.
CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_Task_GetPendingReview]
    @ReviewerId INT
AS
BEGIN
    SET NOCOUNT ON;
    SELECT i.[id] AS instanceId, i.[taskId], i.[title], i.[priority], i.[scheduledDate], i.[dueAt],
           i.[completedAt], i.[completionRemarks], i.[assigneeId], a.[name] AS assigneeName
    FROM [dbo].[TRN_TaskInstance] i
    JOIN [dbo].[TRN_Task] k ON k.[id] = i.[taskId]
    JOIN [dbo].[MST_User] a ON a.[id] = i.[assigneeId]
    WHERE i.[isActive] = 1 AND i.[status] = N'PENDING_REVIEW' AND k.[createdById] = @ReviewerId
    ORDER BY i.[completedAt];
END
GO

-- One work item with its history, comments, checklist, time log, approvals and attachments (7 result sets).
CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_TaskInstance_GetDetail]
    @InstanceId INT
AS
BEGIN
    SET NOCOUNT ON;
    SELECT i.*, k.[instructions], k.[expectedOutcome], k.[estimatedMinutes], k.[type], k.[tags], k.[projectId],
           a.[name] AS assigneeName, cr.[id] AS createdById, cr.[name] AS createdByName
    FROM [dbo].[TRN_TaskInstance] i
    JOIN [dbo].[TRN_Task] k ON k.[id] = i.[taskId]
    JOIN [dbo].[MST_User] a ON a.[id] = i.[assigneeId]
    JOIN [dbo].[MST_User] cr ON cr.[id] = k.[createdById]
    WHERE i.[id] = @InstanceId AND i.[isActive] = 1;

    SELECT h.[id], h.[fromStatus], h.[toStatus], h.[actorId], u.[name] AS actorName, h.[remarks], h.[createdAt]
    FROM [dbo].[TRN_StatusHistory] h LEFT JOIN [dbo].[MST_User] u ON u.[id] = h.[actorId]
    WHERE h.[instanceId] = @InstanceId ORDER BY h.[createdAt];

    SELECT c.[id], c.[kind], c.[body], c.[authorId], u.[name] AS authorName, c.[createdAt]
    FROM [dbo].[TRN_Comment] c JOIN [dbo].[MST_User] u ON u.[id] = c.[authorId]
    WHERE c.[instanceId] = @InstanceId ORDER BY c.[createdAt];

    SELECT [id], [text], [done], [doneAt], [doneById], [position] FROM [dbo].[TRN_ChecklistItem]
    WHERE [instanceId] = @InstanceId ORDER BY [position], [id];

    SELECT t.[id], t.[userId], u.[name] AS userName, t.[minutes], t.[note], t.[loggedOn], t.[createdAt]
    FROM [dbo].[TRN_TimeEntry] t JOIN [dbo].[MST_User] u ON u.[id] = t.[userId]
    WHERE t.[instanceId] = @InstanceId ORDER BY t.[loggedOn], t.[id];

    SELECT r.[id], r.[decision], r.[remarks], r.[reviewerId], u.[name] AS reviewerName, r.[createdAt]
    FROM [dbo].[TRN_ApprovalRecord] r JOIN [dbo].[MST_User] u ON u.[id] = r.[reviewerId]
    WHERE r.[instanceId] = @InstanceId ORDER BY r.[createdAt];

    SELECT [id], [kind], [originalName], [storedName], [mimeType], [size], [uploadedById], [createdAt]
    FROM [dbo].[TRN_Attachment] WHERE [instanceId] = @InstanceId ORDER BY [createdAt];
END
GO

-- Change a work item's status, stamp the matching timestamp, and write status history + audit log.
CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_TaskInstance_UpdateStatus]
    @InstanceId INT,
    @ToStatus NVARCHAR(32),
    @ActorId INT,
    @Remarks NVARCHAR(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    DECLARE @From NVARCHAR(32), @Now DATETIME2 = SYSUTCDATETIME();
    BEGIN TRY
    BEGIN TRAN;
        SELECT @From = [status] FROM [dbo].[TRN_TaskInstance] WITH (UPDLOCK, HOLDLOCK) WHERE [id] = @InstanceId AND [isActive] = 1;
        IF @From IS NULL THROW 50001, N'Work item not found.', 1;
        IF @From = @ToStatus THROW 50002, N'Work item already has this status.', 1;
        IF @From IN (N'CANCELLED', N'SKIPPED') THROW 50003, N'Cancelled or skipped work items cannot change status.', 1;

        UPDATE [dbo].[TRN_TaskInstance] SET
            [status] = @ToStatus,
            [startedAt] = CASE WHEN @ToStatus = N'IN_PROGRESS' AND [startedAt] IS NULL THEN @Now ELSE [startedAt] END,
            [completedAt] = CASE WHEN @ToStatus IN (N'COMPLETED', N'PENDING_REVIEW') THEN @Now
                                 WHEN @ToStatus IN (N'RETURNED', N'REOPENED') THEN NULL ELSE [completedAt] END,
            [completionRemarks] = CASE WHEN @ToStatus IN (N'COMPLETED', N'PENDING_REVIEW') THEN @Remarks ELSE [completionRemarks] END,
            [approvedAt] = CASE WHEN @ToStatus = N'APPROVED' THEN @Now WHEN @ToStatus IN (N'RETURNED', N'REOPENED') THEN NULL ELSE [approvedAt] END,
            [disposedAt] = CASE WHEN @ToStatus = N'DISPOSED' THEN @Now ELSE [disposedAt] END,
            [skipReason] = CASE WHEN @ToStatus = N'SKIPPED' THEN @Remarks ELSE [skipReason] END,
            [updatedAt] = @Now
        WHERE [id] = @InstanceId;

        INSERT INTO [dbo].[TRN_StatusHistory] ([instanceId], [fromStatus], [toStatus], [actorId], [remarks])
        VALUES (@InstanceId, @From, @ToStatus, @ActorId, @Remarks);

        IF @ToStatus = N'DISPOSED' AND NOT EXISTS (SELECT 1 FROM [dbo].[TRN_DisposalRecord] WHERE [instanceId] = @InstanceId)
            INSERT INTO [dbo].[TRN_DisposalRecord] ([instanceId], [disposedById], [remarks]) VALUES (@InstanceId, @ActorId, @Remarks);

        INSERT INTO [dbo].[TRN_AuditLog] ([actorId], [action], [entityType], [entityId], [details])
        VALUES (@ActorId, N'instance.status', N'TaskInstance', CAST(@InstanceId AS NVARCHAR(20)),
                N'{"from":"' + @From + N'","to":"' + @ToStatus + N'"}');
    COMMIT;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK;
        THROW;
    END CATCH;
    SELECT @InstanceId AS instanceId, @From AS fromStatus, @ToStatus AS toStatus;
END
GO

-- Reviewer decision on a submitted work item: APPROVED -> APPROVED, REJECTED / RETURNED -> RETURNED.
CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_Approval_Record]
    @InstanceId INT,
    @ReviewerId INT,
    @Decision NVARCHAR(32),
    @Remarks NVARCHAR(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    IF @Decision NOT IN (N'APPROVED', N'REJECTED', N'RETURNED') THROW 50004, N'Decision must be APPROVED, REJECTED or RETURNED.', 1;
    IF NOT EXISTS (SELECT 1 FROM [dbo].[TRN_TaskInstance] WHERE [id] = @InstanceId AND [isActive] = 1 AND [status] = N'PENDING_REVIEW')
        THROW 50005, N'Work item is not waiting for review.', 1;
    DECLARE @To NVARCHAR(32) = CASE WHEN @Decision = N'APPROVED' THEN N'APPROVED' ELSE N'RETURNED' END;
    BEGIN TRY
    BEGIN TRAN;
        INSERT INTO [dbo].[TRN_ApprovalRecord] ([instanceId], [reviewerId], [decision], [remarks]) VALUES (@InstanceId, @ReviewerId, @Decision, @Remarks);
        EXEC [dbo].[SP_TRN_TaskInstance_UpdateStatus] @InstanceId = @InstanceId, @ToStatus = @To, @ActorId = @ReviewerId, @Remarks = @Remarks;
    COMMIT;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK;
        THROW;
    END CATCH;
END
GO

-- Move a work item to another person.
CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_TaskInstance_Reassign]
    @InstanceId INT,
    @ToUserId INT,
    @ByUserId INT,
    @Reason NVARCHAR(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    DECLARE @From INT;
    BEGIN TRY
    BEGIN TRAN;
        SELECT @From = [assigneeId] FROM [dbo].[TRN_TaskInstance] WITH (UPDLOCK, HOLDLOCK) WHERE [id] = @InstanceId AND [isActive] = 1;
        IF @From IS NULL THROW 50001, N'Work item not found.', 1;
        IF @From = @ToUserId THROW 50006, N'Work item is already assigned to this person.', 1;
        IF NOT EXISTS (SELECT 1 FROM [dbo].[MST_User] WHERE [id] = @ToUserId AND [isActive] = 1) THROW 50007, N'New assignee is not an active user.', 1;
        UPDATE [dbo].[TRN_TaskInstance] SET [assigneeId] = @ToUserId, [updatedAt] = SYSUTCDATETIME() WHERE [id] = @InstanceId;
        INSERT INTO [dbo].[TRN_Reassignment] ([instanceId], [fromUserId], [toUserId], [byUserId], [reason]) VALUES (@InstanceId, @From, @ToUserId, @ByUserId, @Reason);
        INSERT INTO [dbo].[TRN_Notification] ([userId], [type], [title], [body], [instanceId], [dedupeKey])
        VALUES (@ToUserId, N'REASSIGNED', N'Work item reassigned to you', ISNULL(@Reason, N''), @InstanceId,
                N'reassign:' + CAST(@InstanceId AS NVARCHAR(20)) + N':' + CONVERT(NVARCHAR(30), SYSUTCDATETIME(), 126));
        INSERT INTO [dbo].[TRN_AuditLog] ([actorId], [action], [entityType], [entityId], [details])
        VALUES (@ByUserId, N'instance.reassign', N'TaskInstance', CAST(@InstanceId AS NVARCHAR(20)),
                N'{"from":' + CAST(@From AS NVARCHAR(20)) + N',"to":' + CAST(@ToUserId AS NVARCHAR(20)) + N'}');
    COMMIT;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK;
        THROW;
    END CATCH;
END
GO

CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_Comment_Add]
    @InstanceId INT,
    @AuthorId INT,
    @Body NVARCHAR(MAX),
    @Kind NVARCHAR(32) = N'COMMENT'   -- COMMENT, CLARIFICATION or BLOCKER
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM [dbo].[TRN_TaskInstance] WHERE [id] = @InstanceId AND [isActive] = 1) THROW 50001, N'Work item not found.', 1;
    INSERT INTO [dbo].[TRN_Comment] ([instanceId], [authorId], [kind], [body]) VALUES (@InstanceId, @AuthorId, @Kind, @Body);
    SELECT CAST(SCOPE_IDENTITY() AS INT) AS id;
END
GO

CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_TimeEntry_Add]
    @InstanceId INT,
    @UserId INT,
    @Minutes INT,
    @LoggedOn DATE,
    @Note NVARCHAR(MAX) = N''
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM [dbo].[TRN_TaskInstance] WHERE [id] = @InstanceId AND [isActive] = 1) THROW 50001, N'Work item not found.', 1;
    IF @Minutes <= 0 OR @Minutes > 1440 THROW 50008, N'Minutes must be between 1 and 1440.', 1;
    INSERT INTO [dbo].[TRN_TimeEntry] ([instanceId], [userId], [minutes], [note], [loggedOn])
    VALUES (@InstanceId, @UserId, @Minutes, ISNULL(@Note, N''), CONVERT(CHAR(10), @LoggedOn, 23));
    SELECT CAST(SCOPE_IDENTITY() AS INT) AS id;
END
GO

CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_Notification_GetUnread]
    @UserId INT,
    @Top INT = 50
AS
BEGIN
    SET NOCOUNT ON;
    SELECT TOP (@Top) n.[id], n.[type], n.[title], n.[body], n.[instanceId], n.[createdAt]
    FROM [dbo].[TRN_Notification] n
    WHERE n.[userId] = @UserId AND n.[readAt] IS NULL
      AND (n.[instanceId] IS NULL OR EXISTS (SELECT 1 FROM [dbo].[TRN_TaskInstance] x WHERE x.[id] = n.[instanceId] AND x.[isActive] = 1))
    ORDER BY n.[createdAt] DESC;
END
GO

-- Mark one notification, or all of a user's notifications when @NotificationId is NULL, as read.
CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_Notification_MarkRead]
    @UserId INT,
    @NotificationId INT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE [dbo].[TRN_Notification] SET [readAt] = SYSUTCDATETIME()
    WHERE [userId] = @UserId AND [readAt] IS NULL AND (@NotificationId IS NULL OR [id] = @NotificationId);
    SELECT @@ROWCOUNT AS updated;
END
GO

-- Soft-delete a task: task + its work items get isActive = 0, recurrence stops, dependency links are removed,
-- sub-tasks are detached and unread notifications about it are cleared. Nothing is physically deleted.
CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_Task_Delete]
    @TaskId INT,
    @ActorId INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    DECLARE @Now DATETIME2 = SYSUTCDATETIME(), @Title NVARCHAR(MAX);
    BEGIN TRY
    BEGIN TRAN;
        SELECT @Title = [title] FROM [dbo].[TRN_Task] WITH (UPDLOCK, HOLDLOCK) WHERE [id] = @TaskId AND [isActive] = 1;
        IF @Title IS NULL THROW 50001, N'Task not found or already deleted.', 1;
        UPDATE [dbo].[TRN_Task] SET [isActive] = 0, [deletedAt] = @Now, [deletedById] = @ActorId, [updatedAt] = @Now WHERE [id] = @TaskId;
        UPDATE [dbo].[TRN_TaskInstance] SET [isActive] = 0, [updatedAt] = @Now WHERE [taskId] = @TaskId;
        UPDATE [dbo].[TRN_RecurrenceSeries] SET [status] = N'ENDED', [endedAt] = @Now, [updatedAt] = @Now WHERE [taskId] = @TaskId AND [status] <> N'ENDED';
        DELETE FROM [dbo].[TRN_TaskDependency] WHERE [taskId] = @TaskId OR [blockedById] = @TaskId;
        UPDATE [dbo].[TRN_Task] SET [parentId] = NULL, [updatedAt] = @Now WHERE [parentId] = @TaskId;
        UPDATE n SET n.[readAt] = ISNULL(n.[readAt], @Now), n.[emailedAt] = ISNULL(n.[emailedAt], @Now)
        FROM [dbo].[TRN_Notification] n JOIN [dbo].[TRN_TaskInstance] i ON i.[id] = n.[instanceId]
        WHERE i.[taskId] = @TaskId;
        INSERT INTO [dbo].[TRN_AuditLog] ([actorId], [action], [entityType], [entityId], [details])
        VALUES (@ActorId, N'task.delete', N'Task', CAST(@TaskId AS NVARCHAR(20)), N'{"soft":true}');
    COMMIT;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK;
        THROW;
    END CATCH;
    SELECT @TaskId AS taskId, CAST(0 AS BIT) AS isActive;
END
GO

-- Soft-delete a project: isActive = 0. Its tasks are kept and become "no project", as in the app.
CREATE OR ALTER PROCEDURE [dbo].[SP_MST_Project_Delete]
    @ProjectId INT,
    @ActorId INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    DECLARE @Now DATETIME2 = SYSUTCDATETIME(), @Tasks INT, @Ids NVARCHAR(MAX);
    BEGIN TRY
    BEGIN TRAN;
        IF NOT EXISTS (SELECT 1 FROM [dbo].[MST_Project] WITH (UPDLOCK, HOLDLOCK) WHERE [id] = @ProjectId AND [isActive] = 1)
            THROW 50001, N'Project not found or already deleted.', 1;
        SELECT @Tasks = COUNT(*) FROM [dbo].[TRN_Task] WHERE [projectId] = @ProjectId;
        SET @Ids = ISNULL(STUFF((SELECT N',' + CAST([id] AS NVARCHAR(20)) FROM [dbo].[TRN_Task] WHERE [projectId] = @ProjectId ORDER BY [id] FOR XML PATH(''), TYPE).value('.', 'NVARCHAR(MAX)'), 1, 1, N''), N'');
        UPDATE [dbo].[TRN_Task] SET [projectId] = NULL, [updatedAt] = @Now WHERE [projectId] = @ProjectId;
        UPDATE [dbo].[MST_Project] SET [isActive] = 0, [deletedAt] = @Now, [deletedById] = @ActorId, [updatedAt] = @Now WHERE [id] = @ProjectId;
        INSERT INTO [dbo].[TRN_AuditLog] ([actorId], [action], [entityType], [entityId], [details])
        VALUES (@ActorId, N'project.delete', N'Project', CAST(@ProjectId AS NVARCHAR(20)), N'{"soft":true,"detachedTasks":' + CAST(@Tasks AS NVARCHAR(20)) + N',"taskIds":[' + @Ids + N']}');
    COMMIT;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK;
        THROW;
    END CATCH;
    SELECT @ProjectId AS projectId, CAST(0 AS BIT) AS isActive;
END
GO

-- Restore a soft-deleted task (same rules as the Deleted Items page in TaskFlow):
-- task + work items back to isActive = 1; a recurrence stopped by the delete restarts (PAUSED if it was paused);
-- links to a parent task or project that is itself still deleted are dropped. Dependency links are not restored.
CREATE OR ALTER PROCEDURE [dbo].[SP_TRN_Task_Restore]
    @TaskId INT,
    @ActorId INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    DECLARE @Now DATETIME2 = SYSUTCDATETIME(), @DeletedAt DATETIME2, @ParentId INT, @ProjectId INT, @Title NVARCHAR(MAX), @Found BIT = 0;
    BEGIN TRY
    BEGIN TRAN;
        SELECT @Found = 1, @DeletedAt = [deletedAt], @ParentId = [parentId], @ProjectId = [projectId], @Title = [title]
        FROM [dbo].[TRN_Task] WITH (UPDLOCK, HOLDLOCK) WHERE [id] = @TaskId AND [isActive] = 0;
        IF @Found = 0 THROW 50001, N'Deleted task not found.', 1;

        UPDATE [dbo].[TRN_Task] SET
            [isActive] = 1, [deletedAt] = NULL, [deletedById] = NULL, [updatedAt] = @Now,
            [parentId] = CASE WHEN @ParentId IS NOT NULL AND NOT EXISTS (SELECT 1 FROM [dbo].[TRN_Task] x WHERE x.[id] = @ParentId AND x.[isActive] = 1) THEN NULL ELSE [parentId] END,
            [projectId] = CASE WHEN @ProjectId IS NOT NULL AND NOT EXISTS (SELECT 1 FROM [dbo].[MST_Project] x WHERE x.[id] = @ProjectId AND x.[isActive] = 1) THEN NULL ELSE [projectId] END
        WHERE [id] = @TaskId;

        UPDATE [dbo].[TRN_TaskInstance] SET [isActive] = 1, [updatedAt] = @Now WHERE [taskId] = @TaskId;

        -- The delete ended the recurrence at the same moment; undo exactly that.
        UPDATE [dbo].[TRN_RecurrenceSeries]
        SET [status] = CASE WHEN [pausedAt] IS NOT NULL THEN N'PAUSED' ELSE N'ACTIVE' END, [endedAt] = NULL, [updatedAt] = @Now
        WHERE [taskId] = @TaskId AND [status] = N'ENDED' AND @DeletedAt IS NOT NULL AND [endedAt] IS NOT NULL
          AND ABS(DATEDIFF(MILLISECOND, [endedAt], @DeletedAt)) < 5000;

        INSERT INTO [dbo].[TRN_AuditLog] ([actorId], [action], [entityType], [entityId], [details])
        VALUES (@ActorId, N'task.restore', N'Task', CAST(@TaskId AS NVARCHAR(20)), N'{}');
    COMMIT;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK;
        THROW;
    END CATCH;
    SELECT @TaskId AS taskId, N'TSK-' + RIGHT(N'000000' + CAST(@TaskId AS NVARCHAR(10)), 6) AS taskNo, CAST(1 AS BIT) AS isActive;
END
GO

-- Restore a soft-deleted project: isActive = 1 and the tasks it held (taskIds recorded in the audit log when it was
-- deleted) move back into it, unless they have since been moved to another project. Needs compatibility level 130+ (OPENJSON).
CREATE OR ALTER PROCEDURE [dbo].[SP_MST_Project_Restore]
    @ProjectId INT,
    @ActorId INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    DECLARE @Now DATETIME2 = SYSUTCDATETIME(), @Details NVARCHAR(MAX), @Reattached INT = 0;
    BEGIN TRY
    BEGIN TRAN;
        IF NOT EXISTS (SELECT 1 FROM [dbo].[MST_Project] WITH (UPDLOCK, HOLDLOCK) WHERE [id] = @ProjectId AND [isActive] = 0)
            THROW 50001, N'Deleted project not found.', 1;

        SELECT TOP 1 @Details = [details] FROM [dbo].[TRN_AuditLog]
        WHERE [action] = N'project.delete' AND [entityType] = N'Project' AND [entityId] = CAST(@ProjectId AS NVARCHAR(20))
        ORDER BY [id] DESC;

        UPDATE [dbo].[MST_Project] SET [isActive] = 1, [deletedAt] = NULL, [deletedById] = NULL, [updatedAt] = @Now WHERE [id] = @ProjectId;

        IF ISJSON(@Details) = 1
        BEGIN
            UPDATE k SET k.[projectId] = @ProjectId, k.[updatedAt] = @Now
            FROM [dbo].[TRN_Task] k
            JOIN OPENJSON(@Details, N'$.taskIds') j ON TRY_CAST(j.[value] AS INT) = k.[id]
            WHERE k.[projectId] IS NULL;
            SET @Reattached = @@ROWCOUNT;
        END

        INSERT INTO [dbo].[TRN_AuditLog] ([actorId], [action], [entityType], [entityId], [details])
        VALUES (@ActorId, N'project.restore', N'Project', CAST(@ProjectId AS NVARCHAR(20)), N'{"reattachedTasks":' + CAST(@Reattached AS NVARCHAR(20)) + N'}');
    COMMIT;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK;
        THROW;
    END CATCH;
    SELECT @ProjectId AS projectId, @Reattached AS reattachedTasks, CAST(1 AS BIT) AS isActive;
END
GO

-- Deleted tasks and projects (isActive = 0), newest first.
CREATE OR ALTER PROCEDURE [dbo].[SP_RPT_Deleted_Items]
AS
BEGIN
    SET NOCOUNT ON;
    SELECT N'Task' AS itemType, k.[id], k.[title] AS name, k.[deletedAt], k.[deletedById], u.[name] AS deletedBy
    FROM [dbo].[TRN_Task] k LEFT JOIN [dbo].[MST_User] u ON u.[id] = k.[deletedById]
    WHERE k.[isActive] = 0
    UNION ALL
    SELECT N'Project', p.[id], p.[name], p.[deletedAt], p.[deletedById], u.[name]
    FROM [dbo].[MST_Project] p LEFT JOIN [dbo].[MST_User] u ON u.[id] = p.[deletedById]
    WHERE p.[isActive] = 0
    ORDER BY [deletedAt] DESC;
END
GO

/* ----------------------------------------------- Reports ----------------------------------------------- */

-- Organisation dashboard tiles for a scheduled-date range.
CREATE OR ALTER PROCEDURE [dbo].[SP_RPT_Dashboard_Summary]
    @FromDate DATE,
    @ToDate DATE,
    @DepartmentId INT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @F CHAR(10) = CONVERT(CHAR(10), @FromDate, 23), @T CHAR(10) = CONVERT(CHAR(10), @ToDate, 23);
    SELECT
        (SELECT COUNT(*) FROM [dbo].[MST_User] u WHERE u.[isActive] = 1 AND (@DepartmentId IS NULL OR u.[departmentId] = @DepartmentId)) AS activeUsers,
        COUNT(*) AS totalWorkItems,
        SUM(CASE WHEN i.[status] IN (N'ASSIGNED', N'RETURNED', N'REOPENED') THEN 1 ELSE 0 END) AS [open],
        SUM(CASE WHEN i.[status] = N'IN_PROGRESS' THEN 1 ELSE 0 END) AS inProgress,
        SUM(CASE WHEN i.[status] IN (N'ASSIGNED', N'IN_PROGRESS', N'RETURNED', N'REOPENED') AND i.[dueAt] < SYSUTCDATETIME() THEN 1 ELSE 0 END) AS overdue,
        SUM(CASE WHEN i.[status] = N'PENDING_REVIEW' THEN 1 ELSE 0 END) AS pendingReview,
        SUM(CASE WHEN i.[status] IN (N'COMPLETED', N'APPROVED') THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN i.[status] = N'DISPOSED' THEN 1 ELSE 0 END) AS disposed,
        CAST(100.0 * SUM(CASE WHEN i.[status] IN (N'COMPLETED', N'APPROVED', N'DISPOSED') THEN 1 ELSE 0 END)
             / NULLIF(SUM(CASE WHEN i.[status] NOT IN (N'CANCELLED', N'SKIPPED') THEN 1 ELSE 0 END), 0) AS DECIMAL(5, 1)) AS completionPct
    FROM [dbo].[TRN_TaskInstance] i
    JOIN [dbo].[MST_User] a ON a.[id] = i.[assigneeId]
    WHERE i.[isActive] = 1 AND i.[scheduledDate] BETWEEN @F AND @T
      AND (@DepartmentId IS NULL OR a.[departmentId] = @DepartmentId);
END
GO

-- Open / overdue / finished work per department.
CREATE OR ALTER PROCEDURE [dbo].[SP_RPT_Department_Workload]
    @FromDate DATE,
    @ToDate DATE
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @F CHAR(10) = CONVERT(CHAR(10), @FromDate, 23), @T CHAR(10) = CONVERT(CHAR(10), @ToDate, 23);
    SELECT ISNULL(d.[name], N'(No department)') AS department,
           COUNT(i.[id]) AS workItems,
           SUM(CASE WHEN i.[status] IN (N'ASSIGNED', N'IN_PROGRESS', N'RETURNED', N'REOPENED') THEN 1 ELSE 0 END) AS [open],
           SUM(CASE WHEN i.[status] IN (N'ASSIGNED', N'IN_PROGRESS', N'RETURNED', N'REOPENED') AND i.[dueAt] < SYSUTCDATETIME() THEN 1 ELSE 0 END) AS overdue,
           SUM(CASE WHEN i.[status] = N'PENDING_REVIEW' THEN 1 ELSE 0 END) AS pendingReview,
           SUM(CASE WHEN i.[status] IN (N'COMPLETED', N'APPROVED', N'DISPOSED') THEN 1 ELSE 0 END) AS finished
    FROM [dbo].[TRN_TaskInstance] i
    JOIN [dbo].[MST_User] a ON a.[id] = i.[assigneeId]
    LEFT JOIN [dbo].[MST_Department] d ON d.[id] = a.[departmentId]
    WHERE i.[isActive] = 1 AND i.[scheduledDate] BETWEEN @F AND @T
    GROUP BY d.[name]
    ORDER BY overdue DESC, [open] DESC;
END
GO

-- Per-person delivery: assigned, finished, finished on time, overdue.
CREATE OR ALTER PROCEDURE [dbo].[SP_RPT_User_Performance]
    @FromDate DATE,
    @ToDate DATE,
    @DepartmentId INT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @F CHAR(10) = CONVERT(CHAR(10), @FromDate, 23), @T CHAR(10) = CONVERT(CHAR(10), @ToDate, 23);
    SELECT a.[id] AS userId, a.[employeeCode], a.[name], d.[name] AS department,
           COUNT(i.[id]) AS assigned,
           SUM(CASE WHEN i.[status] IN (N'COMPLETED', N'APPROVED', N'DISPOSED') THEN 1 ELSE 0 END) AS finished,
           SUM(CASE WHEN i.[status] IN (N'COMPLETED', N'APPROVED', N'DISPOSED') AND i.[completedAt] <= i.[dueAt] THEN 1 ELSE 0 END) AS onTime,
           SUM(CASE WHEN i.[status] IN (N'ASSIGNED', N'IN_PROGRESS', N'RETURNED', N'REOPENED') AND i.[dueAt] < SYSUTCDATETIME() THEN 1 ELSE 0 END) AS overdue,
           ISNULL((SELECT SUM(t.[minutes]) FROM [dbo].[TRN_TimeEntry] t WHERE t.[userId] = a.[id] AND t.[loggedOn] BETWEEN @F AND @T), 0) AS minutesLogged
    FROM [dbo].[MST_User] a
    LEFT JOIN [dbo].[MST_Department] d ON d.[id] = a.[departmentId]
    LEFT JOIN [dbo].[TRN_TaskInstance] i ON i.[assigneeId] = a.[id] AND i.[isActive] = 1 AND i.[scheduledDate] BETWEEN @F AND @T AND i.[status] NOT IN (N'CANCELLED', N'SKIPPED')
    WHERE a.[isActive] = 1 AND (@DepartmentId IS NULL OR a.[departmentId] = @DepartmentId)
    GROUP BY a.[id], a.[employeeCode], a.[name], d.[name]
    ORDER BY a.[name];
END
GO

-- Logged time vs estimate per work item.
CREATE OR ALTER PROCEDURE [dbo].[SP_RPT_Time_Report]
    @FromDate DATE,
    @ToDate DATE,
    @UserId INT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @F CHAR(10) = CONVERT(CHAR(10), @FromDate, 23), @T CHAR(10) = CONVERT(CHAR(10), @ToDate, 23);
    SELECT u.[name] AS userName, i.[id] AS instanceId, i.[title], p.[name] AS projectName,
           SUM(t.[minutes]) AS minutesLogged, k.[estimatedMinutes],
           MIN(t.[loggedOn]) AS firstLogged, MAX(t.[loggedOn]) AS lastLogged
    FROM [dbo].[TRN_TimeEntry] t
    JOIN [dbo].[MST_User] u ON u.[id] = t.[userId]
    JOIN [dbo].[TRN_TaskInstance] i ON i.[id] = t.[instanceId] AND i.[isActive] = 1
    JOIN [dbo].[TRN_Task] k ON k.[id] = i.[taskId]
    LEFT JOIN [dbo].[MST_Project] p ON p.[id] = k.[projectId]
    WHERE t.[loggedOn] BETWEEN @F AND @T AND (@UserId IS NULL OR t.[userId] = @UserId)
    GROUP BY u.[name], i.[id], i.[title], p.[name], k.[estimatedMinutes]
    ORDER BY u.[name], minutesLogged DESC;
END
GO

-- Recurring tasks: occurrences due, done, done on time.
CREATE OR ALTER PROCEDURE [dbo].[SP_RPT_Recurring_Compliance]
    @FromDate DATE,
    @ToDate DATE
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @F CHAR(10) = CONVERT(CHAR(10), @FromDate, 23), @T CHAR(10) = CONVERT(CHAR(10), @ToDate, 23);
    SELECT k.[id] AS taskId, k.[title], s.[frequency], s.[status] AS seriesStatus,
           COUNT(i.[id]) AS due,
           SUM(CASE WHEN i.[status] IN (N'COMPLETED', N'APPROVED', N'DISPOSED') THEN 1 ELSE 0 END) AS done,
           SUM(CASE WHEN i.[status] IN (N'COMPLETED', N'APPROVED', N'DISPOSED') AND i.[completedAt] <= i.[dueAt] THEN 1 ELSE 0 END) AS onTime,
           CAST(100.0 * SUM(CASE WHEN i.[status] IN (N'COMPLETED', N'APPROVED', N'DISPOSED') THEN 1 ELSE 0 END) / NULLIF(COUNT(i.[id]), 0) AS DECIMAL(5, 1)) AS compliancePct
    FROM [dbo].[TRN_RecurrenceSeries] s
    JOIN [dbo].[TRN_Task] k ON k.[id] = s.[taskId] AND k.[isActive] = 1
    LEFT JOIN [dbo].[TRN_TaskInstance] i ON i.[seriesId] = s.[id] AND i.[isActive] = 1 AND i.[scheduledDate] BETWEEN @F AND @T
         AND i.[status] NOT IN (N'CANCELLED', N'SKIPPED') AND i.[dueAt] <= SYSUTCDATETIME()
    GROUP BY k.[id], k.[title], s.[frequency], s.[status]
    ORDER BY compliancePct;
END
GO

-- Audit trail with paging.
CREATE OR ALTER PROCEDURE [dbo].[SP_RPT_AuditLog]
    @FromDate DATE = NULL,
    @ToDate DATE = NULL,
    @ActorId INT = NULL,
    @EntityType NVARCHAR(400) = NULL,
    @Page INT = 1,
    @PageSize INT = 100
AS
BEGIN
    SET NOCOUNT ON;
    SELECT l.[id], l.[createdAt], l.[actorId], u.[name] AS actorName, l.[action], l.[entityType], l.[entityId], l.[details], l.[ip],
           COUNT(*) OVER () AS totalRows
    FROM [dbo].[TRN_AuditLog] l
    LEFT JOIN [dbo].[MST_User] u ON u.[id] = l.[actorId]
    WHERE (@FromDate IS NULL OR l.[createdAt] >= @FromDate)
      AND (@ToDate IS NULL OR l.[createdAt] < DATEADD(DAY, 1, CAST(@ToDate AS DATETIME2)))
      AND (@ActorId IS NULL OR l.[actorId] = @ActorId)
      AND (@EntityType IS NULL OR l.[entityType] = @EntityType)
    ORDER BY l.[createdAt] DESC, l.[id] DESC
    OFFSET (@Page - 1) * @PageSize ROWS FETCH NEXT @PageSize ROWS ONLY;
END
GO
