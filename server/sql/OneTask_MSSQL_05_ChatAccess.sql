/* Who may use chat. A row = the person has chat; no row = they never see it. Granted by a Super Administrator in Settings > People.
   Needs 04_Chat first. Adds one table, changes nothing else, safe to run again. */
IF OBJECT_ID(N'dbo.MST_ChatAccess', N'U') IS NULL
    CREATE TABLE dbo.MST_ChatAccess (
        userId      INT          NOT NULL CONSTRAINT PK_ChatAccess PRIMARY KEY CONSTRAINT FK_ChatAccess_User REFERENCES dbo.MST_User (id),
        grantedById INT          NULL CONSTRAINT FK_ChatAccess_By REFERENCES dbo.MST_User (id),
        grantedAt   DATETIME2(3) NOT NULL CONSTRAINT DF_ChatAccess_At DEFAULT SYSUTCDATETIME()
    );
GO
