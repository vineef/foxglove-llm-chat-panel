# LLM Chat panel for Foxglove

A [Foxglove](https://foxglove.dev) extension that adds a chat panel for talking to a language model over ROS. The panel publishes your prompts to one topic and shows the replies received on another.

The extension does not include a model. You need a ROS node that subscribes to the prompt topic and publishes its answers to the response topic.

![LLM Chat panel showing a prompt and the model response](https://raw.githubusercontent.com/vineef/foxglove-llm-chat-panel/main/images/print.png)

## Features

- Chat-style history of prompts and responses
- Markdown rendering for responses (sanitized; images and other embedded media are removed)
- Text field that grows as you type (Enter sends, Shift+Enter adds a new line)
- Optional timestamps
- Configurable names, colors, font size, and history length
- ROS 1 and ROS 2 publishing

## Requirements

- Foxglove
- A live connection that supports publishing
- Topics of type `std_msgs/String` (ROS 1) or `std_msgs/msg/String` (ROS 2)
- Node.js and npm, to build from source

## Installation

From the root of the repository:

```sh
npm install
npm run local-install
```

Then open the Foxglove desktop app, or press `Ctrl+R` if it is already open, and add the **LLM Chat** panel to your layout.

## Configuration

Open the panel settings and choose the two topics. They must be different.

| Section | Setting | Default |
| --- | --- | --- |
| Topics and publishing | Prompt | empty |
| Topics and publishing | Response | empty |
| Topics and publishing | Publish type | ROS 2 |
| Appearance | Font size | 14 |
| Appearance | Panel background | `#121619` |
| Appearance | Show timestamps | on |
| Appearance | Markdown in responses | on |
| Prompt messages | Name, bubble background, text color | `You` |
| Response messages | Name, bubble background, text color | `LLM` |
| History | Maximum messages | 1000 |

## Behavior

- The history is kept only while the panel is open. It is cleared when you press **Clear**, change either topic, or seek in the data source.
- A prompt appears as soon as it is sent. This does not confirm that the model received it.
- Messages published to the prompt topic by other nodes also appear in the history.

## Known issue: non-ASCII text on ROS 2

When publishing on ROS 2, text with non-ASCII characters (such as accented letters) was observed to arrive truncated at the end. The likely cause is that the message size is computed from the number of characters instead of the number of UTF-8 bytes, outside this extension.

As a workaround, the panel appends one space for each extra byte, so that the spaces are cut off instead of your text. On a connection that does not have this problem, the subscriber receives those trailing spaces, so trim the text if that matters to your node.

## Development

| Command | Description |
| --- | --- |
| `npm run build` | Build the extension |
| `npm run local-install` | Build and install into the local Foxglove desktop app |
| `npm run lint` | Run ESLint |
| `npm run package` | Create a `.foxe` file for distribution |

See the Foxglove documentation on [publishing extensions](https://docs.foxglove.dev/docs/visualization/extensions/publish/).

## Author

Vinicius Grilo (<viniciusgrilo@unipb.pt>)

## License

[MIT](LICENSE)
