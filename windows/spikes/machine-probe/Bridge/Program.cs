// Native messaging echo: 4-byte little-endian length, then JSON. One message, then exit.
using System.Buffers.Binary;
using System.Text;

using var input = Console.OpenStandardInput();
using var output = Console.OpenStandardOutput();
var header = new byte[4];
input.ReadExactly(header);
var length = BinaryPrimitives.ReadInt32LittleEndian(header);
if (length is < 0 or > 65536) return 2;
var body = new byte[length];
input.ReadExactly(body);
var reply = Encoding.UTF8.GetBytes($"{{\"ok\":true,\"received\":{length}}}");
BinaryPrimitives.WriteInt32LittleEndian(header, reply.Length);
output.Write(header);
output.Write(reply);
output.Flush();
return 0;
