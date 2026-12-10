// Blaze Print Bridge for Windows (.NET 8 Companion Skeleton)
// Connects securely over outbound HTTPS to the Blaze Print backend using short-lived device pairing tokens.
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

Console.WriteLine("Blaze Print Bridge v1.0 (.NET 8 Windows Companion)");
Console.WriteLine("Configure BLAZE_API_URL and pair via one-time 6-digit pairing code from /shop/bridge.");

var apiUrl = Environment.GetEnvironmentVariable("BLAZE_API_URL") ?? "https://your-domain.vercel.app";
var deviceToken = Environment.GetEnvironmentVariable("BLAZE_DEVICE_TOKEN") ?? "";

if (string.IsNullOrWhiteSpace(deviceToken))
{
    Console.Write("Enter one-time pairing code from Blaze Print Dashboard: ");
    var code = Console.ReadLine()?.Trim();
    Console.WriteLine($"Ready to exchange pairing code '{code}' with {apiUrl}/api/bridge/pair.");
    return;
}

using var http = new HttpClient { BaseAddress = new Uri(apiUrl) };
http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", deviceToken);

while (true)
{
    try
    {
        var resp = await http.GetAsync("/api/bridge/poll");
        if (resp.IsSuccessStatusCode)
        {
            var payload = await resp.Content.ReadAsStringAsync();
            Console.WriteLine($"[{DateTimeOffset.Now:HH:mm:ss}] Poll OK: {payload}");
            // Next phase: verify idempotency key, fetch signed document URL, render via PDFium/LibreOffice,
            // submit to System.Drawing.Printing / Windows PrintDocument spooler, and POST status.
        }
    }
    catch (Exception ex)
    {
        Console.Error.WriteLine($"Bridge poll warning: {ex.Message}");
    }
    await Task.Delay(TimeSpan.FromSeconds(3));
}
