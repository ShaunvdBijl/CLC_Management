using System.Text.Json.Serialization;
using ClcManagement.Api.Application.Auth;
using ClcManagement.Api.Application.Services;
using ClcManagement.Api.Hubs;
using ClcManagement.Api.Infrastructure.Data;
using ClcManagement.Api.Infrastructure.Storage;
using ClcManagement.Api.Middleware;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;
using Microsoft.Identity.Web;
using Npgsql;

var builder = WebApplication.CreateBuilder(args);

// Support Railway / Render dynamic PORT environment variable
var dynamicPort = Environment.GetEnvironmentVariable("PORT");
if (!string.IsNullOrWhiteSpace(dynamicPort))
{
    builder.WebHost.UseUrls($"http://0.0.0.0:{dynamicPort}");
}

// Database: supports both Npgsql ConnectionStrings:DefaultConnection and Railway/Render DATABASE_URL URIs
var connectionString = ResolveConnectionString(builder.Configuration);
builder.Services.AddDbContext<AppDbContext>(options =>
    options.UseNpgsql(connectionString));

var authMode = builder.Configuration["Auth:Mode"]
    ?? builder.Configuration["AUTH_MODE"]
    ?? (builder.Environment.IsDevelopment() ? "DevMock" : "EntraId");

if (authMode.Equals("DevMock", StringComparison.OrdinalIgnoreCase) && builder.Environment.IsDevelopment())
{
    builder.Services.AddAuthentication(DevMockAuthHandler.SchemeName)
        .AddScheme<AuthenticationSchemeOptions, DevMockAuthHandler>(DevMockAuthHandler.SchemeName, _ => { });
}
else
{
    builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
        .AddMicrosoftIdentityWebApi(builder.Configuration.GetSection("AzureAd"));

    builder.Services.Configure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, options =>
    {
        options.Events = new JwtBearerEvents
        {
            OnMessageReceived = context =>
            {
                var accessToken = context.Request.Query["access_token"];
                var path = context.HttpContext.Request.Path;
                if (!string.IsNullOrEmpty(accessToken) && path.StartsWithSegments("/hubs/notifications"))
                {
                    context.Token = accessToken;
                }
                return Task.CompletedTask;
            }
        };
    });
}

builder.Services.AddAuthorization();

builder.Services.AddScoped<ICurrentUserService, CurrentUserService>();
builder.Services.AddScoped<INotificationService, NotificationService>();
builder.Services.AddSingleton<IStorageService, LocalVolumeStorageService>();

builder.Services.AddControllers()
    .AddJsonOptions(opts =>
    {
        opts.JsonSerializerOptions.Converters.Add(new JsonStringEnumConverter());
    });
builder.Services.AddSignalR();
builder.Services.AddOpenApi();

builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    options.KnownIPNetworks.Clear();
    options.KnownProxies.Clear();
});

var allowedOriginsRaw = builder.Configuration["Cors:AllowedOrigins"]
    ?? builder.Configuration["CORS_ALLOWED_ORIGINS"]
    ?? "http://localhost:5173";
var allowedOrigins = allowedOriginsRaw.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

builder.Services.AddCors(options =>
{
    options.AddPolicy("FrontendPolicy", policy =>
    {
        policy.WithOrigins(allowedOrigins)
            .AllowAnyHeader()
            .AllowAnyMethod()
            .AllowCredentials();
    });
});

var app = builder.Build();

using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
    await DatabaseSchemaSync.EnsureSchemaUpToDateAsync(db);
    await DbSeeder.SeedAsync(db);
}

app.UseForwardedHeaders();
app.UseMiddleware<ExceptionHandlingMiddleware>();

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi();
}

app.UseCors("FrontendPolicy");

var storageRoot = builder.Configuration["Storage:RootPath"]
    ?? builder.Configuration["STORAGE_ROOT_PATH"]
    ?? Path.Combine(app.Environment.ContentRootPath, "uploads", "posters");
Directory.CreateDirectory(storageRoot);

app.UseStaticFiles(new StaticFileOptions
{
    FileProvider = new PhysicalFileProvider(Path.GetFullPath(storageRoot)),
    RequestPath = "/uploads/posters",
    OnPrepareResponse = ctx =>
    {
        ctx.Context.Response.Headers.CacheControl = "public, max-age=86400";
    }
});

app.UseAuthentication();
app.UseAuthorization();

app.MapGet("/health", () => Results.Ok(new { status = "healthy", utcTime = DateTime.UtcNow }));
app.MapControllers();
app.MapHub<NotificationHub>("/hubs/notifications");

app.Run();

static string ResolveConnectionString(IConfiguration config)
{
    var raw = config["DATABASE_URL"]
        ?? config.GetConnectionString("DefaultConnection")
        ?? throw new InvalidOperationException("DATABASE_URL or ConnectionStrings:DefaultConnection must be configured.");

    if (!raw.StartsWith("postgres://", StringComparison.OrdinalIgnoreCase) &&
        !raw.StartsWith("postgresql://", StringComparison.OrdinalIgnoreCase))
    {
        return raw;
    }

    var uri = new Uri(raw);
    var userInfo = uri.UserInfo.Split(':', 2);
    var csb = new NpgsqlConnectionStringBuilder
    {
        Host = uri.Host,
        Port = uri.Port > 0 ? uri.Port : 5432,
        Database = uri.AbsolutePath.TrimStart('/'),
        Username = Uri.UnescapeDataString(userInfo[0]),
        Password = userInfo.Length > 1 ? Uri.UnescapeDataString(userInfo[1]) : string.Empty,
        SslMode = SslMode.Prefer
    };
    return csb.ConnectionString;
}

public partial class Program { }
