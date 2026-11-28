/* =====================================================================================================
   TaskFlow - upgrade 03: restore procedures
   Run on the TaskFlow database after TaskFlow_MSSQL_02_SoftDelete.sql. Safe to run more than once.
     SP_TRN_Task_Restore     @TaskId, @ActorId     - brings a deleted task and its work items back (isActive = 1)
     SP_MST_Project_Restore  @ProjectId, @ActorId  - brings a deleted project back and re-attaches its tasks
     SP_MST_Project_Delete   (updated)             - now records the detached task ids so a restore can re-attach them
   Requires database compatibility level 130 or higher (SQL Server 2016+) for OPENJSON.
   ===================================================================================================== */

USE [TaskFlow];
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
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
