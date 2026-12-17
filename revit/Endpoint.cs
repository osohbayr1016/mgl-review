using System;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace MglReviewBridge
{
    // No cookies, tokens, filenames or arbitrary commands cross this boundary.
    internal sealed class Endpoint : IDisposable
    {
        private const string Origin = "https://mgl-review.pages.dev";
        private const string Uid = "[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}-(?:[a-f0-9]{8}|[a-f0-9]{16})";
        private static readonly Regex Open = new Regex(@"\Aopen\|[a-f0-9]{64}\|" + Uid + @"\|" + Uid + @"\z");
        private const string Coordinate = @"\|(?:[0-9]{1,6}|1000000)";
        private static readonly Regex View = new Regex(@"\Aview\|[a-f0-9]{64}\|" + Uid + @"\z");
        private static readonly Regex Locate = new Regex(@"\Alocate\|[a-f0-9]{64}\|" + Uid +
            Coordinate + Coordinate + @"\|[1-9][0-9]{0,7}\z");
        private readonly HttpListener listener = new HttpListener();
        private readonly string authority;
        private readonly Func<string, Task<string>> dispatch;
        private readonly bool localPilot;
        private readonly SyncSession sync;

        internal Endpoint(int port, Func<string, Task<string>> dispatch, bool localPilot = false, SyncSession sync = null)
        {
            this.sync = sync;
            this.dispatch = dispatch;
            this.localPilot = localPilot;
            authority = "127.0.0.1:" + port;
            listener.Prefixes.Add("http://" + authority + "/mgl-review/");
            listener.Start();
            _ = Listen();
        }

        internal static bool Valid(string body) =>
            body == "selection" || body == "model" || body == "sheets" || Open.IsMatch(body) ||
            View.IsMatch(body) || Locate.IsMatch(body);

        // A single request at a time. An idle client cannot hold a connection indefinitely.
        private async Task Listen()
        {
            while (listener.IsListening)
            {
                HttpListenerContext context;
                try { context = await listener.GetContextAsync().ConfigureAwait(false); }
                catch (ObjectDisposedException) { return; }
                catch (HttpListenerException) { return; }
                try { await Respond(context).ConfigureAwait(false); }
                catch (Exception ex) when (ex is IOException || ex is HttpListenerException || ex is InvalidOperationException) { }
                finally
                {
                    try { context.Response.Close(); } catch (HttpListenerException) { }
                }
            }
        }

        private async Task Respond(HttpListenerContext context)
        {
            var request = context.Request;
            var response = context.Response;
            response.StatusCode = 403;
            var origin = request.Headers["Origin"];
            if (request.Headers["Host"] != authority || request.RawUrl != "/mgl-review/" ||
                !IPAddress.IsLoopback(request.RemoteEndPoint.Address) ||
                !(origin == Origin || (localPilot && origin == "http://127.0.0.1:8080"))) return;
            response.Headers["Cache-Control"] = "no-store";
            response.Headers["Access-Control-Allow-Origin"] = origin;
            if (request.HttpMethod == "OPTIONS")
            {
                if (request.Headers["Access-Control-Request-Method"] != "POST") return;
                response.Headers["Access-Control-Allow-Methods"] = "POST";
                response.Headers["Access-Control-Allow-Headers"] = "X-MGL-Revit, Content-Type";
                response.Headers["Access-Control-Allow-Private-Network"] = "true";
                response.StatusCode = 204;
                return;
            }
            var desktop = request.Headers["X-MGL-Revit"] == "2" && sync != null;
            if (request.HttpMethod != "POST" || (!desktop && request.Headers["X-MGL-Revit"] != "1")) return;
            response.StatusCode = 400;
            if (request.ContentLength64 < 1 || request.ContentLength64 > (desktop ? SyncSession.MaxBytes : 200)) return;
            var buffer = new byte[(int)request.ContentLength64];
            var deadline = Task.Delay(2000);
            for (int offset = 0; offset < buffer.Length;)
            {
                var read = request.InputStream.ReadAsync(buffer, offset, buffer.Length - offset);
                if (await Task.WhenAny(read, deadline).ConfigureAwait(false) != read || read.Result == 0) return;
                offset += read.Result;
            }
            var message = Encoding.ASCII.GetString(buffer);
            if (!desktop && !Valid(message)) return;
            var result = desktop ? sync.Exchange(message) : await dispatch(message).ConfigureAwait(false);
            if (result == "invalid") return;
            var bytes = Encoding.UTF8.GetBytes(result);
            response.StatusCode = 200;
            response.ContentType = "text/plain; charset=utf-8";
            response.ContentLength64 = bytes.Length;
            await response.OutputStream.WriteAsync(bytes, 0, bytes.Length).ConfigureAwait(false);
        }

        public void Dispose() => listener.Close();
    }
}
